import { GAME_WALK_HELP } from "@permitzip/bim-viewer-3d/walk-keys";
import { Button, Input, MutinyWordmark } from "@permitzip/bim-ui";
import {
  Box,
  Mic,
  MicOff,
  Users,
  Link,
  MapPin,
  Building2,
  House,
  CircleHelp,
  X,
  ChevronUp,
  ChevronDown,
  MonitorUp,
  MessageSquare,
  PhoneOff,
  Send,
  Maximize,
} from "lucide-react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { themeStyleSheet } from "@permitzip/bim-ui";

export function mount() {
  const style = document.createElement("style");
  style.textContent = themeStyleSheet();
  document.head.prepend(style);
  const root = createRoot(document.body);
  flushSync(() =>
    root.render(
      <>
        <header>
          <div className="brand">
            <MutinyWordmark />
            <span>Meetings</span>
          </div>
          <div className="location">
            <MapPin />
            <span id="place">Meeting lobby</span>
          </div>
          <div className="spacer"></div>
          <div className="actions" hidden>
            <Button id="people" title="People and locations">
              <Users />
              <span id="count">1 here</span>
            </Button>
            <Button className="soft" id="invite">
              <Link />
              Invite
            </Button>
            <Button
              id="choose"
              className="soft"
              hidden
              title="Open your building from a Mutiny GLB"
              aria-label="Open your building from a Mutiny GLB"
            >
              <Box />
              <span>Open model</span>
            </Button>
            <Button id="move" className="primary" hidden>
              <Building2 />
              <span>Try sample</span>
            </Button>
          </div>
        </header>
        <main>
          <canvas tabIndex={0} aria-label="Walkable meeting space"></canvas>
          <section id="welcome">
            <form id="join">
              <div id="eyebrow" />
              <h1 id="title">Meet in Mutiny</h1>
              <p id="intro">
                Invite people to a rooftop lobby. Explore your own building or try the sample studio together.
              </p>
              <label htmlFor="name">Your name</label>
              <Input
                autoComplete="given-name"
                maxLength={40}
                placeholder="Enter your name"
                id="name"
                required
                autoFocus
              />
              <div id="microw">
                <Button
                  id="micStart"
                  type="button"
                  className="circle"
                  aria-label="Join with microphone on"
                  aria-pressed="false"
                >
                  <MicOff />
                  <Mic />
                </Button>
                <span id="audioLabel">Join muted</span>
              </div>
              <div id="host-code" hidden>
                <label htmlFor="code">Host code</label>
                <Input id="code" type="password" autoComplete="off" maxLength={256} />
              </div>
              <Button id="go" className="primary" type="submit" disabled>
                Start meeting
              </Button>
              <small id="privacy">
                Anyone with the invite can join. Your name and movements are visible to others.
              </small>
              <p role="alert" id="error" hidden></p>
            </form>
          </section>
          <div id="inroom" hidden>
            <div id="you">
              <div id="badge"></div>
              <div>
                <b id="myname"></b>
                <small id="myrole"></small>
              </div>
            </div>
            <div id="tools">
              <Button id="home" aria-label="Back to start" title="Back to start">
                <House />
              </Button>
              <Button id="help" aria-label="Show controls" title="Controls">
                <CircleHelp />
              </Button>
            </div>
            <section id="hints">
              <span id="how">Move your mouse to look. Hold near any edge to keep turning.</span>
              <span id="keys">{GAME_WALK_HELP.ground}</span>
              <Button id="hide" aria-label="Hide tips">
                <X />
              </Button>
            </section>
            <div id="touch">
              <Button data-dir="forward" aria-label="Walk forward">
                <ChevronUp />
              </Button>
              <Button data-dir="back" aria-label="Walk backward">
                <ChevronDown />
              </Button>
            </div>
            <nav>
              <Button id="mic">
                <MicOff />
                <Mic />
                <span>Unmute</span>
              </Button>
              <Button id="share">
                <MonitorUp />
                <span>Share screen</span>
              </Button>
              <Button id="chat">
                <MessageSquare />
                <span>Chat</span>
                <b id="unread" hidden aria-live="polite" />
              </Button>
              <Button id="leave" className="danger">
                <PhoneOff />
                <span>Leave</span>
              </Button>
            </nav>
            <Button id="resume" hidden className="primary">
              Resume walking
            </Button>
            <Button id="listen" hidden className="primary">
              Enable sound
            </Button>
            <aside id="panel" hidden>
              <div className="row">
                <h2></h2>
                <Button id="close" aria-label="Close">
                  <X />
                </Button>
              </div>
              <section id="list" hidden>
                <div id="attendees" />
                <p id="alone" hidden>
                  Copy the invite link to bring someone into this room.
                </p>
                <div id="reconnect" hidden>
                  <p>Voice or sharing unavailable. You can still walk and chat.</p>
                  <Button id="retry" className="soft">
                    Retry connection
                  </Button>
                </div>
              </section>
              <section id="messages" hidden>
                <small id="chat-route"></small>
                <div id="history" role="log" aria-label="Meeting messages"></div>
                <form id="send">
                  <Input
                    id="draft"
                    autoComplete="off"
                    aria-label="Message"
                    maxLength={300}
                    placeholder="Message the group"
                  />
                  <Button aria-label="Send" className="primary">
                    <Send />
                  </Button>
                </form>
              </section>
              <section id="project" hidden>
                <p>
                  In Mutiny, use Export 3D / DWG to save a geometry-only GLB up to 48 MB. Everyone in this
                  meeting, including late arrivals, receives the entire file and can keep it.
                </p>
                <p>Use an approved export. Stay connected while people join.</p>
                <Input type="file" id="file" accept=".glb" aria-label="Mutiny GLB file" />
                <Button id="publish" className="primary" disabled>
                  Share building with everyone
                </Button>
              </section>
              <section id="end" hidden>
                <p>End the meeting for everyone or leave it running for the others.</p>
                <Button id="endall" className="danger">
                  End for everyone
                </Button>
                <Button id="exit">Just leave</Button>
              </section>
              <section id="copy" hidden>
                <label htmlFor="url">Copy link · Anyone with this link can join</label>
                <Input id="url" readOnly />
              </section>
            </aside>
            <section id="screen" hidden>
              <div className="row">
                <span id="sharing"></span>
                <Button id="expand" aria-label="Resize presentation">
                  <Maximize />
                </Button>
              </div>
              <video autoPlay muted playsInline></video>
            </section>
          </div>
          <div id="toast" role="status" hidden></div>
          <section id="done" hidden>
            <h1>Meeting ended</h1>
            <p></p>
            <a href="/">Start another meeting</a>
          </section>
        </main>
      </>,
    ),
  );
}

type Attendee = {
  id: string;
  name: string;
  status: string;
  canVisit: boolean;
};
let roster: ReturnType<typeof createRoot> | undefined;

// Keep the participant buttons mounted across position updates, including keyboard focus.
export function renderPeople(rows: Attendee[], visit: (id: string) => void) {
  roster ??= createRoot(document.getElementById("attendees")!);
  roster.render(
    <>
      {rows.map((person) => (
        <div className="row" key={person.id}>
          <div>
            <b>{person.name}</b>
            <small>{person.status}</small>
          </div>
          {person.canVisit && (
            <Button className="soft" aria-label={"Go to " + person.name} onClick={() => visit(person.id)}>
              <MapPin /> Go to
            </Button>
          )}
        </div>
      ))}
    </>,
  );
}
