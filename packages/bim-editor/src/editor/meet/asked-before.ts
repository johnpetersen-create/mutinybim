const KEY = 'mutiny.meet.asked'
/** Private browsing: it lasts while this page is open. */
let unsaved = false

/** Whether an assistant ever took up a request made from this browser. Until then the meeting explains what asking is. */
export function askedBefore(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return unsaved
  }
}

export function noteAsked(): void {
  try {
    localStorage.setItem(KEY, '1')
  } catch {
    unsaved = true
  }
}
