// One offerer per pair. Pre-negotiate both media slots so muting and presenting
// never restart the game or require renegotiation.
export function connections(self, callbacks, iceServers = []) {
  const peers = new Map();
  // A participant can disappear from presence before their ticket expires.
  // Never recycle the same negotiation ID if that participant comes back.
  const absent = new Map();
  let mic = null,
    display = null,
    closed = false;
  const current = (link) => !closed && peers.get(link.id) === link;
  const ready = (link) =>
    link &&
    !link.failed &&
    !link.waiting &&
    link.pc.connectionState !== "disconnected" &&
    link.channel?.readyState === "open";

  function watch(link) {
    clearTimeout(link.watchdog);
    link.watchdog = setTimeout(() => {
      link.waiting = false;
      fail(link);
    }, 15_000);
  }

  // The lower ID always starts the next attempt. A simultaneous retry request
  // carries the previous generation and will be ignored once we move on.
  function retry(link) {
    if (!current(link) || link.waiting) return;
    if (self < link.id) {
      drop(link.id);
      add(link, link.generation + 1);
    } else {
      link.retried = true;
      link.waiting = true;
      link.failed = false;
      watch(link);
      callbacks.signal({ to: link.id, data: { type: "retry", generation: link.generation } });
    }
    callbacks.state();
  }

  function fail(link) {
    if (!current(link) || link.waiting || link.failed) return;
    if (!link.retried) return retry(link);
    clearTimeout(link.watchdog);
    link.failed = true;
    callbacks.warn("Voice could not connect to " + link.name + ". Retry or use your call for audio.");
    callbacks.state();
  }

  function add({ id, name }, generation = 0) {
    const pc = new RTCPeerConnection({ iceServers });
    const audio = self < id ? pc.addTransceiver("audio", { direction: "sendrecv" }) : null;
    const video = self < id ? pc.addTransceiver("video", { direction: "sendrecv" }) : null;
    const sound = document.createElement("audio");
    sound.autoplay = true;
    sound.playsInline = true;
    document.body.append(sound);
    const link = {
      pc,
      generation,
      retried: generation > 0,
      audio,
      video,
      sound,
      id,
      candidates: [],
      name,
      channel: null,
      stream: null,
    };
    peers.set(id, link);
    watch(link);
    const signal = (data) => {
      if (current(link)) callbacks.signal({ to: id, data: { ...data, generation } });
    };
    // Keep the offer/answer ahead of early trickle candidates on the wire.
    const early = [];
    link.publish = (description) => {
      signal({ type: description.type, sdp: description.sdp });
      link.published = true;
      for (const candidate of early.splice(0)) signal(candidate);
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !current(link)) return;
      const data = { type: "ice", candidate: candidate.toJSON() };
      if (link.published) signal(data);
      else early.push(data);
    };
    pc.onconnectionstatechange = () => {
      if (!current(link)) return;
      if (["failed", "closed"].includes(pc.connectionState)) return fail(link);
      if (pc.connectionState === "disconnected" && !link.waiting) watch(link);
      if (pc.connectionState === "connected" && ready(link)) clearTimeout(link.watchdog);
      callbacks.state();
    };
    pc.ontrack = ({ track }) => {
      if (!current(link)) return;
      const stream = new MediaStream([track]);
      if (track.kind === "audio") {
        sound.srcObject = stream;
        const play = () => current(link) && sound.play().catch(() => current(link) && callbacks.blocked());
        track.onunmute = play;
        play();
      } else {
        link.stream = stream;
        if (current(link) && link.presenting) callbacks.screen(id, stream, link.name);
        track.onunmute = () => {
          if (current(link) && link.presenting) callbacks.screen(id, stream, link.name);
        };
        track.onmute = () => current(link) && callbacks.screen(id, null);
      }
    };
    function attach(channel) {
      link.channel = channel;
      channel.onclose = () => fail(link);
      channel.onopen = () => {
        if (!current(link)) return;
        clearTimeout(link.watchdog);
        link.failed = false;
        link.waiting = false;
        callbacks.state();
        if (display) channel.send(JSON.stringify({ screen: true }));
      };
      channel.onmessage = (e) => {
        if (!current(link) || typeof e.data !== "string" || e.data.length > 1024) return;
        let msg;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (!msg) return;
        if (typeof msg.chat === "string") callbacks.chat(name, msg.chat.slice(0, 300));
        if (typeof msg.screen === "boolean") {
          link.presenting = msg.screen;
          callbacks.screen(id, msg.screen ? link.stream : null, name);
        }
        if (msg.want && typeof msg.want === "string") callbacks.want?.(id, msg.want, pc);
        if (msg.pose) callbacks.pose(id, msg.pose, msg.stage);
      };
    }
    pc.ondatachannel = (e) => {
      if (!current(link)) return e.channel.close();
      if (e.channel.label === "room" && !link.channel) attach(e.channel);
      else if (e.channel.label.startsWith("project:")) callbacks.file?.(id, e.channel);
      else e.channel.close();
    };
    if (self < id) {
      attach(pc.createDataChannel("room"));
      async function offer() {
        if (mic) await audio.sender.replaceTrack(mic);
        if (display) await video.sender.replaceTrack(display);
        if (!current(link)) return;
        const description = await pc.createOffer();
        if (!current(link)) return;
        await pc.setLocalDescription(description);
        link.publish(description);
      }
      offer().catch(() => fail(link));
    }
    return link;
  }
  function drop(id) {
    const link = peers.get(id);
    if (!link) return;
    peers.delete(id);
    clearTimeout(link.watchdog);
    link.pc.close();
    link.sound.srcObject = null;
    link.sound.remove();
    callbacks.screen(id, null);
  }
  function send(data) {
    const body = JSON.stringify(data);
    const direct = data.chat ? new Set() : null;
    for (const link of peers.values()) {
      if (!ready(link) || link.channel.bufferedAmount >= 65536) continue;
      try {
        link.channel.send(body);
        direct?.add(link.id);
      } catch {
        // A channel may close between its readiness check and send.
        fail(link);
      }
    }
    return direct;
  }
  async function stopDisplay() {
    display?.stop();
    display = null;
    callbacks.screen(self, null);
    send({ screen: false });
    await Promise.all([...peers.values()].map((link) => link.video?.sender.replaceTrack(null)));
  }
  function mute() {
    mic?.stop();
    mic = null;
    for (const { audio } of peers.values()) void audio?.sender.replaceTrack(null);
    callbacks.state();
  }
  return {
    retry() {
      let count = 0;
      for (const link of [...peers.values()]) {
        if (!link.failed) continue;
        retry(link);
        count++;
      }
      return count;
    },
    update(people) {
      if (closed) return;
      const now = Date.now();
      for (const [id, record] of absent) if (record.until <= now) absent.delete(id);
      for (const [id, link] of peers) {
        if (people.some((p) => p.id === id)) continue;
        absent.set(id, { generation: link.generation, until: now + 45_000 });
        drop(id);
      }
      if (typeof RTCPeerConnection === "undefined") return;
      for (const person of people) {
        if (peers.has(person.id)) continue;
        const previous = absent.get(person.id);
        absent.delete(person.id);
        add(person, previous ? previous.generation + Number(self < person.id) : 0);
      }
    },
    async receive({ sender, payload }) {
      let link = peers.get(sender);
      if (!link) return;
      const generation = payload.generation ?? 0;
      if (payload.type === "retry") {
        if (self < sender && generation === link.generation) retry(link);
        return;
      }
      if (generation > link.generation && payload.type === "offer" && sender < self) {
        drop(sender);
        link = add(link, generation);
      }
      if (generation !== link.generation) return;
      const { pc, candidates } = link;
      if (payload.type === "ice") {
        if (pc.remoteDescription) await pc.addIceCandidate(payload.candidate);
        else if (candidates.length < 128) candidates.push(payload.candidate);
        return;
      }
      if (payload.type !== (sender < self ? "offer" : "answer") || link.negotiating) return;
      link.negotiating = true;
      await pc.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
      if (!current(link)) return;
      for (const c of candidates.splice(0)) await pc.addIceCandidate(c);
      if (payload.type === "offer") {
        // The answerer must use the offered transceivers. Creating a second
        // pair would attach its microphone and screen to unnegotiated tracks.
        for (const transceiver of pc.getTransceivers()) {
          const kind = transceiver.receiver.track.kind;
          if (kind !== "audio" && kind !== "video") continue;
          link[kind] = transceiver;
          transceiver.direction = "sendrecv";
          await transceiver.sender.replaceTrack(kind === "audio" ? mic : display);
        }
        if (!current(link)) return;
        const answer = await pc.createAnswer();
        if (!current(link)) return;
        await pc.setLocalDescription(answer);
        link.publish(answer);
      }
    },
    async toggleMic() {
      if (closed) return;
      if (mic) return mute();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const track = stream.getAudioTracks()[0];
      if (closed) {
        track.stop();
        return;
      }
      mic = track;
      mic.onended = mute;
      try {
        await Promise.all([...peers.values()].map((link) => link.audio?.sender.replaceTrack(mic)));
      } catch (err) {
        mute();
        throw err;
      }
      callbacks.state();
    },
    async present() {
      if (closed) return;
      if (display) return stopDisplay();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 12, max: 24 } },
        audio: false,
      });
      const track = stream.getVideoTracks()[0];
      if (closed) {
        track.stop();
        return;
      }
      display = track;
      display.onended = stopDisplay;
      await Promise.all([...peers.values()].map((link) => link.video?.sender.replaceTrack(track)));
      send({ screen: true });
      callbacks.screen(self, stream, "You");
    },
    listen() {
      for (const { sound } of peers.values()) if (sound.srcObject) sound.play().catch(callbacks.blocked);
    },
    connected: (id) => Boolean(ready(peers.get(id))),
    state(id) {
      const link = peers.get(id);
      return link?.failed ? "failed" : link?.waiting ? "connecting" : link?.pc.connectionState;
    },
    muted: () => !mic,
    presenting: () => !!display,
    send,
    close() {
      closed = true;
      absent.clear();
      for (const id of peers.keys()) drop(id);
      mic?.stop();
      display?.stop();
    },
  };
}
