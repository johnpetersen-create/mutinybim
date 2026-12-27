// Keeps the Approvals count, the tab title and the waiting notices current without a reload.
const nav = document.querySelector("[data-approvals-nav]");
const count = document.querySelector("[data-approvals-count]");
const notices = document.querySelector("[data-approvals-shown]");
const fresh = document.querySelector("[data-approvals-new]");
const problem = document.querySelector("[data-approvals-problem]");
const shown = new Set((notices?.getAttribute("data-approvals-shown") ?? "").split(",").filter(Boolean));
const title = document.title.replace(/^\(\d+\) /, "");
const EVERY_MS = 8000;
let failures = 0;
let timer = 0;

function show(waiting) {
  const ids = waiting.map((w) => String(w.id));
  if (count) {
    count.textContent = String(ids.length);
    count.hidden = ids.length === 0;
  }
  if (nav) nav.setAttribute("aria-label", ids.length > 0 ? `Approvals, ${ids.length} waiting for you` : "Approvals");
  document.title = `${ids.length > 0 ? `(${ids.length}) ` : ""}${title}`;
  for (const notice of document.querySelectorAll("[data-approval-notice]")) notice.hidden = !ids.includes(notice.getAttribute("data-approval-notice"));
  for (const { id, outdated } of waiting) {
    // The model changed since this page loaded, and the request can't be approved any more.
    const notice = typeof outdated === "string" ? document.querySelector(`[data-approval-notice="${CSS.escape(String(id))}"]`) : null;
    const why = notice?.querySelector("[data-approval-why]");
    if (why) why.textContent = outdated;
    const decline = notice?.querySelector('button[value="decline"]');
    if (decline) decline.textContent = "Dismiss";
  }
  const more = document.querySelector("[data-approval-more]");
  if (more) more.hidden = ids.length <= document.querySelectorAll("[data-approval-notice]").length;
  if (fresh) fresh.hidden = !ids.some((id) => !shown.has(id));
}

function failed(why) {
  failures += 1;
  console.error("[mutinybim-web] checking for approval requests failed", why);
  if (problem && failures >= 3) problem.hidden = false;
}

async function check() {
  if (document.visibilityState !== "visible") return;
  try {
    const response = await fetch("/api/hosted/approvals/waiting", { credentials: "same-origin", headers: { accept: "application/json" } });
    if (response.status === 401) {
      // Signed out in another tab: the next click asks to log in again.
      window.clearInterval(timer);
      return;
    }
    if (!response.ok) return failed({ status: response.status });
    const body = await response.json();
    if (!Array.isArray(body?.waiting)) return failed({ body });
    failures = 0;
    if (problem) problem.hidden = true;
    show(body.waiting);
  } catch (err) {
    failed(err);
  }
}

// A visible editor in a different window should dismiss the open review
// immediately. This hint carries no account data and never authorizes a read.
document.querySelector('form[action="/logout"]')?.addEventListener("submit", () => {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel("mutinybim:review-firm");
    channel.postMessage("changed");
    channel.close();
  } catch {
    // The editor also handles a signed-out response from its existing check.
  }
});

if (nav) {
  timer = window.setInterval(check, EVERY_MS);
  document.addEventListener("visibilitychange", check);
}
