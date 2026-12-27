import { GAME_WALK_HELP } from "@permitzip/bim-viewer-3d/walk-keys";
import { mount, renderPeople } from "../shell.tsx";
import { setupBanner } from "./banner.js";
import { api } from "./api.js";
import { readPose } from "../pose.ts";

import { inspectBuilding, LIMIT, publishFile, receiveFile } from "./building.js";
import { connections } from "@permitzip/bim-meetings/mesh";
import { voiceCertificate } from "@permitzip/bim-meetings/certificate";
const $ = (q) => document.querySelector(q);
let room = location.hash.slice(1);

mount();
// Read the invite before creating a WebGL context. Software rendering can
// block the main thread long enough to time out even a local HTTP response.
let preview, previewError;
try {
  preview = room ? await api("info", { room }) : await api("config", {});
} catch (error) {
  previewError = error;
}
let graphics = true;
const { enter, clearBuilding, prepareBuilding, installBuilding, updateBanner } = await import(
  "./world.js"
).catch(() => {
  graphics = false;
  const unavailable = () => {};
  return {
    enter: () => ({
      pose: () => null,
      receive: unavailable,
      stop: unavailable,
      hold: unavailable,
      reset: unavailable,
      resume: unavailable,
    }),
    clearBuilding: unavailable,
    updateBanner: unavailable,
  };
});
let host;
try {
  if (room) host = sessionStorage.getItem("host." + room);
} catch {
  /* Storage may be disabled. The current tab can still host. */
}
const banner = setupBanner(!room, updateBanner);
let me,
  world,
  rtc,
  name,
  stage = "lobby",
  awaiting = [],
  ack = 0,
  people = [],
  live = false,
  tipTimer,
  timer,
  syncing = false,
  failures = 0,
  sharing,
  joinMic = false;
let localFile,
  prepared,
  loading = false,
  requestedAt = 0,
  receiving = "",
  ownerStage = "";
const sending = new Map();
const canvas = $("canvas");
if (room) {
  $("#title").textContent = host ? "Welcome back" : "Join the meeting";
  $("#go").textContent = "Join meeting";
  $("#intro").textContent =
    "Enter as an avatar. Everyone can see your name and movement. Voice is shared across the room.";
}
if (preview) {
  if (room) {
    banner.show(preview.banner);
    if (graphics && preview.stage !== "lobby")
      $("#intro").textContent =
        preview.stage === "studio"
          ? "Everyone is in Northline Studio. Join them in the sample building."
          : "Join directly in the shared building. You’ll receive the full model file from the host.";
  } else {
    $("#host-code").hidden = !preview.requireCode;
    $("#code").required = preview.requireCode;
  }
  $("#go").disabled = false;
} else {
  const err = previewError;
  $("#error").hidden = false;
  $("#error").textContent = err.message;
  const retry = document.createElement("a");
  const expired = err.status === 410 || err.status === 400;
  retry.href = expired ? "/" : location.href;
  retry.textContent = expired ? "Return to start" : "Try again";
  if (!expired)
    retry.onclick = (e) => {
      e.preventDefault();
      location.reload();
    };
  $("#error").append(retry);
}
if (!graphics) {
  $("#intro").textContent =
    "3D is unavailable in this browser. Join with voice and chat, or open this link in a browser with WebGL enabled.";
  for (const el of ["#tools", "#hints", "#touch"]) $(el).hidden = true;
}
const coarse = matchMedia("(pointer:coarse)").matches;
if (coarse) $("#how").textContent = "Swipe to look around. Hold the arrows to walk.";
function note(text) {
  const el = $("#toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => (el.hidden = true), 4600);
}
let unread = 0;
const receivedChat = new Set();
const locations = new Map();
function panel(id = "", title = "") {
  $("#panel").hidden = !id;
  $("#panel h2").textContent = title;
  for (const section of document.querySelectorAll("aside section")) section.hidden = section.id !== id;
  if (!id) canvas.focus();
  else if (id === "messages") {
    unread = 0;
    $("#unread").hidden = true;
    $("#history").scrollTop = $("#history").scrollHeight;
    $("#draft").focus();
  } else if (id === "list") list();
}
function screen(id, stream, who) {
  if (!stream && sharing !== id) return;
  sharing = stream ? id : null;
  $("#screen").hidden = !stream;
  $("#screen video").srcObject = stream;
  $("#sharing").textContent = who + " · Screen";
  $("#share span").textContent = rtc.presenting() ? "Stop sharing" : "Share screen";
}
function message(user, text) {
  const row = document.createElement("p"),
    strong = document.createElement("strong");
  strong.textContent = user;
  row.append(strong, document.createElement("br"), text);
  const list = $("#history");
  list.append(row);
  list.scrollTop = list.scrollHeight;
  if (list.children.length > 120) list.firstChild.remove();
  if ($("#messages").hidden || $("#panel").hidden) {
    $("#unread").hidden = false;
    $("#unread").textContent = String(++unread);
    note(user + " · " + text.slice(0, 90));
  }
}
function visit(id) {
  const peer = people.find((p) => p.id === id);
  const target = locations.get(id);
  if (!peer || !target || loading || !graphics || !world.goTo(target)) {
    return note("No clear landing nearby. Ask them to stand on an open floor and try again.");
  }
  panel();
  note("You’re next to " + peer.name + ".");
}
function list() {
  const linked = people.filter((p) => rtc.connected(p.id)).length;
  const failed = people.some((p) => rtc.state(p.id) === "failed");
  $("#count").textContent = people.length + 1 + " here";
  $("#people").setAttribute("aria-label", "People and locations, " + $("#count").textContent);
  const voice = !people.length
    ? ""
    : linked === people.length
      ? "Connected"
      : failed
        ? "Check connections"
        : "Connecting";
  $("#myrole").textContent = [me.isHost ? "Host" : "Guest", rtc.muted() ? "Muted" : "Mic on", voice]
    .filter(Boolean)
    .join(" · ");
  $("#chat-route").textContent = !people.length
    ? "Invite someone to start chatting."
    : linked === people.length
      ? "Direct chat. If a connection drops, messages can pass through the meeting server."
      : "The meeting server relays messages to anyone without a direct connection.";
  if ($("#panel").hidden || $("#list").hidden) return;
  $("#alone").hidden = !!people.length;
  $("#reconnect").hidden = !failed;
  const rows = [{ id: me.id, name: name + " (you)", muted: rtc.muted() }, ...people];
  renderPeople(
    rows.map((p) => ({
      id: p.id,
      name: p.name,
      status:
        p.id !== me.id && !rtc.connected(p.id)
          ? rtc.state(p.id) === "failed"
            ? "Voice unavailable"
            : "Connecting"
          : p.muted
            ? "Muted"
            : "Mic on",
      canVisit: graphics && !loading && locations.has(p.id),
    })),
    visit,
  );
}
function micUI() {
  const muted = rtc.muted();
  $("#mic span").textContent = muted ? "Unmute" : "Mute";
  $("#mic").classList.toggle("live", !muted);
  $("#mic").setAttribute("aria-pressed", String(!muted));
  list();
}
function receive(id, rawPose, place) {
  if (place !== stage || !live || !graphics || loading) return;
  const p = people.find((p) => p.id === id);
  if (!p) return;
  const pose = readPose(rawPose, world.reach);
  if (!pose) return;
  locations.set(id, pose);
  world.receive(id, { id, name: p.name, pose });
}
function walk(place) {
  $("#resume").hidden = true;
  world = enter(place, me.slot, {
    onPose: (pose) => {
      if (!loading) rtc.send({ pose, stage });
    },
    pause: () => {
      if (live) $("#resume").hidden = false;
    },
    flight: (flying) =>
      ($("#keys").textContent = flying ? GAME_WALK_HELP.flight : GAME_WALK_HELP.ground),
  });
}
function move(place) {
  locations.clear();
  stage = place;
  loading = false;
  requestedAt = 0;
  receiving = "";
  const project = place.startsWith("project:");
  $("#choose").hidden = !graphics || !me.isHost || place !== "lobby";
  $("#place").textContent = project
    ? "Shared building"
    : place === "studio"
      ? "Northline Studio"
      : "Meeting lobby";
  $("#move span").textContent = place === "lobby" ? "Try sample" : "Return to lobby";
  $("#move").title =
    place === "lobby"
      ? "Take everyone into Northline Studio, the sample building"
      : "Bring everyone back to the rooftop lobby";
  if (!graphics) {
    walk("lobby");
    return;
  }
  if (!project) {
    localFile = null;
    ownerStage = "";
    clearBuilding();
    walk(place);
    return;
  }
  if (place.split(":")[1] === me.id && prepared) {
    ownerStage = stage;
    installBuilding(prepared);
    prepared = null;
    walk("project");
  } else {
    loading = true;
    walk("lobby");
    $("#place").textContent = "Waiting for building";
    note("Getting the building directly from the host. Keep exploring while you wait.");
  }
}
function requestBuilding() {
  if (!loading || Date.now() - requestedAt < 5000) return;
  if (receiving && Date.now() - requestedAt < 60000) return;
  receiving = "";
  const sender = stage.split(":")[1];
  if (!rtc.connected(sender)) return;
  requestedAt = Date.now();
  rtc.send({ want: stage });
}
function sendBuilding(id, wanted, pc) {
  if (
    !me.isHost ||
    stage !== wanted ||
    stage !== ownerStage ||
    !localFile ||
    Date.now() - (sending.get(id) || 0) < 3500
  )
    return;
  sending.set(id, Date.now());
  publishFile(
    pc,
    stage,
    localFile,
    () => live && stage === wanted,
    () => note("The file transfer was interrupted."),
  );
}
function getBuilding(id, channel) {
  const incoming = channel.label;
  if (!loading || incoming !== stage || receiving || id !== stage.split(":")[1]) return channel.close();
  receiving = incoming;
  const fail = () => {
    if (stage === incoming && loading) {
      receiving = "";
      note("Transfer interrupted. Retrying…");
    }
  };
  receiveFile(
    channel,
    () => live && stage === incoming,
    async (bytes) => {
      try {
        const root = await prepareBuilding(bytes);
        if (!live || incoming !== stage) return;
        installBuilding(root);
        loading = false;
        walk("project");
        $("#place").textContent = "Shared building";
        note("Welcome to the building");
      } catch {
        fail();
      }
    },
    fail,
  );
}
const details = () => ({ room, id: me.id, ticket: me.ticket });
function queue(packet) {
  if (packet.data.sdp?.length > 18400 || new TextEncoder().encode(JSON.stringify(packet)).length >= 23 * 1024)
    return note("Voice setup was too large. You can still walk and chat.");
  awaiting.push(packet);
  if (!syncing) {
    clearTimeout(timer);
    timer = setTimeout(sync, 70);
  }
}
async function sync() {
  if (!live || syncing) return;
  syncing = true;
  const batch = [];
  // Leave 1 KiB of the 24 KiB request for the ticket, ack and current pose.
  let size = 0;
  while (awaiting.length && batch.length < 12) {
    const bytes = new TextEncoder().encode(JSON.stringify(awaiting[0])).length + 1;
    if (size + bytes > 23 * 1024) break;
    size += bytes;
    batch.push(awaiting.shift());
  }
  try {
    const result = await api("sync", {
      ...details(),
      signals: batch,
      ack,
      stage,
      pose: loading ? null : world.pose(),
      muted: rtc.muted(),
    });
    if (!live) return;
    failures = 0;
    if (result.stage !== stage) {
      move(result.stage);
      note("Everyone moved to " + $("#place").textContent);
    }
    for (const old of people) {
      if (!result.peers.some((p) => old.id === p.id)) {
        world.receive(old.id, null);
        locations.delete(old.id);
      }
    }
    for (const p of result.peers)
      if (!people.some((old) => old.id === p.id)) note(p.name + " joined the meeting");
    people = result.peers;
    rtc.update(people);
    requestBuilding();
    for (const p of people) if (p.pose && (!rtc.connected(p.id) || loading)) receive(p.id, p.pose, stage);
    if (result.chatSkipped) note("Some messages could not be delivered. Try again in a moment.");
    for (const signal of result.signals) {
      try {
        if (signal.payload.type === "chat") {
          const sender = people.find((p) => p.id === signal.sender);
          const key = signal.sender + "/" + (signal.payload.messageId ?? signal.id);
          if (sender && !receivedChat.has(key)) {
            receivedChat.add(key);
            if (receivedChat.size > 256) receivedChat.delete(receivedChat.values().next().value);
            message(sender.name, signal.payload.text);
          }
        } else await rtc.receive(signal);
      } catch {
        note("Couldn’t connect voice. Open People to retry.");
      }
      ack = signal.id;
    }
    list();
  } catch (err) {
    if (!live) return;
    if (err.status === 410 || ++failures >= 4)
      return leave(
        err.status === 410 ? "This room is closed." : "Connection lost. Reopen your invite to reconnect.",
        err.status !== 410,
      );
    awaiting.unshift(...batch);
    note("Reconnecting…");
  } finally {
    syncing = false;
    if (live)
      timer = setTimeout(
        sync,
        failures ? 1400 : awaiting.length ? 90 : people.some((p) => !rtc.connected(p.id)) ? 480 : 1200,
      );
  }
}
async function toggleMic() {
  $("#mic").disabled = true;
  try {
    await rtc.toggleMic();
  } catch {
    note("Microphone unavailable. Allow microphone access in your browser or use chat.");
  } finally {
    $("#mic").disabled = false;
  }
  canvas.focus();
}
$("#micStart").onclick = () => {
  joinMic = !joinMic;
  $("#micStart").setAttribute("aria-pressed", String(joinMic));
  $("#micStart").classList.toggle("live", joinMic);
  $("#audioLabel").textContent = joinMic ? "Join with microphone on" : "Join muted";
};
$("#join").onsubmit = async (e) => {
  e.preventDefault();
  name = $("#name").value.trim();
  if (!name) return $("#name").focus();
  if ($("#go").disabled) return;
  $("#error").hidden = true;
  $("#go").disabled = true;
  $("#go").textContent = "Joining…";
  try {
    if (!room) {
      const created = await api("create", { banner: banner.read(), code: $("#code").value });
      $("#code").value = "";
      host = created.host;
      room = created.room;
      history.replaceState(null, "", "#" + room);
      try {
        sessionStorage.setItem("host." + room, host);
      } catch {
        /* Keep the key in memory only. */
      }
    }
    const certificate = await voiceCertificate();
    me = await api("join", { room, name, host });
    banner.show(me.banner);
    rtc = connections(
      me.id,
      {
        file: getBuilding,
        want: sendBuilding,
        pose: receive,
        signal: queue,
        screen,
        warn: note,
        chat: message,
        blocked: () => ($("#listen").hidden = false),
        state: micUI,
      },
      certificate,
      "open",
      me.iceServers,
    );
    live = true;
    document.body.classList.add("joined");
    $(".actions").hidden = false;
    $("#inroom").hidden = false;
    $("#welcome").hidden = true;
    if (!graphics) {
      $("#hints").hidden = false;
      $("#how").textContent = "Voice and chat only. Enable WebGL to join the 3D space.";
      $("#keys").hidden = true;
    }
    $("#move").hidden = !me.isHost;
    $("#myname").textContent = name;
    $("#badge").textContent = name.slice(0, 1).toUpperCase();
    move(me.stage);
    micUI();
    if (joinMic) void toggleMic();
    if (me.isHost) note("Invite others, then use Open model to bring everyone into your building.");
    void sync();
  } catch (err) {
    $("#error").hidden = false;
    $("#error").textContent = err.message;
    $("#go").disabled = false;
    $("#go").textContent = "Try again";
  }
};
function leave(reason, notify = true) {
  if (!live) return;
  live = false;
  clearTimeout(timer);
  if (notify) void api("leave", details(), true).catch(() => {});
  rtc.close();
  world.stop();
  $("#inroom").hidden = true;
  $(".actions").hidden = true;
  $("#toast").hidden = true;
  $("#done").hidden = false;
  $("#done p").textContent = reason;
}
async function transition(next) {
  try {
    await api("stage", { ...details(), host, stage: next });
    if (next === "end") leave("You ended this meeting for everyone.", false);
    else if (!syncing) {
      clearTimeout(timer);
      void sync();
    }
  } catch (err) {
    note(err.message);
  }
}
$("#move").onclick = () => transition(stage === "lobby" ? "studio" : "lobby");
$("#choose").onclick = () => panel("project", "Bring your building");
$("#file").onchange = () => ($("#publish").disabled = !$("#file").files.length);
$("#publish").onclick = async () => {
  const file = $("#file").files[0];
  if (!file || file.size > LIMIT) return note("Choose a GLB up to 48 MB.");
  $("#publish").disabled = true;
  try {
    const bytes = inspectBuilding(await file.arrayBuffer());
    const model = await prepareBuilding(bytes);
    if (stage !== "lobby" || !live) return;
    prepared = model;
    localFile = bytes;
    sending.clear();
    panel();
    await transition("project");
  } catch {
    note("Choose a self-contained Mutiny geometry GLB up to 48 MB.");
  } finally {
    $("#publish").disabled = false;
  }
};
$("#invite").onclick = async () => {
  const url = location.origin + "/#" + room;
  try {
    await navigator.clipboard.writeText(url);
    note("Link copied. Anyone with it can join.");
  } catch {
    panel("copy", "Invite people");
    $("#url").value = url;
    $("#url").select();
  }
};
$("#people").onclick = () => panel("list", "In this meeting");
$("#retry").onclick = () => {
  if (rtc.retry()) note("Reconnecting voice and shared content…");
  list();
};
$("#mic").onclick = toggleMic;
$("#listen").onclick = () => {
  $("#listen").hidden = true;
  rtc.listen();
};
$("#chat").onclick = () => panel("messages", "Meeting chat");
$("#send").onsubmit = (e) => {
  e.preventDefault();
  const chat = $("#draft").value.trim();
  if (!chat) return;
  if (!people.length) return note("Waiting for another person to join.");
  if (awaiting.length > 32) return note("Chat is catching up. Try again in a moment.");
  const messageId = crypto.randomUUID();
  const direct = rtc.send({ chat });
  for (const p of people)
    if (!direct.has(p.id)) queue({ to: p.id, data: { type: "chat", messageId, text: chat } });
  message("You", chat);
  $("#draft").value = "";
};
$("#close").onclick = () => panel();
$("#leave").onclick = () => (me.isHost ? panel("end", "Leave the meeting?") : leave("You left the meeting."));
$("#endall").onclick = () => transition("end");
$("#exit").onclick = () => leave("You left the meeting. Others can stay.");
$("#help").onclick = () => {
  $("#hints").hidden = !$("#hints").hidden;
  canvas.focus();
};
$("#hide").onclick = () => {
  $("#hints").hidden = true;
  canvas.focus();
};
$("#share").onclick = async () => {
  try {
    await rtc.present();
  } catch (err) {
    if (err.name !== "NotAllowedError") note("Screen sharing is unavailable in this browser.");
  }
};
$("#expand").onclick = () => $("#screen").classList.toggle("large");
$("#resume").onclick = () => {
  world.resume();
  $("#resume").hidden = true;
};
$("#home").onclick = () => {
  world.reset();
  $("#resume").hidden = true;
};
for (const b of document.querySelectorAll("[data-dir]")) {
  b.onpointerdown = (e) => {
    b.setPointerCapture(e.pointerId);
    world.hold(b.dataset.dir, true);
  };
  b.onlostpointercapture = () => world.hold(b.dataset.dir, false);
}
window.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && !$("#panel").hidden) {
      e.preventDefault();
      panel();
    }
  },
  true,
);
window.addEventListener("pagehide", () => leave("You left the meeting."));
