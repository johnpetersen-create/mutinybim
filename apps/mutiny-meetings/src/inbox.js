export function createInbox(message, warn) {
  const receivedChat = new Set();
  let ack = 0;
  return {
    get ack() {
      return ack;
    },
    accept(signals, people, rtc) {
      for (const signal of signals) {
        const { sender, payload } = signal;
        if (payload.type === "chat") {
          const person = people.find((p) => p.id === sender);
          const key = sender + "/" + (payload.messageId ?? signal.id);
          if (person && !receivedChat.has(key)) {
            receivedChat.add(key);
            if (receivedChat.size > 256) receivedChat.delete(receivedChat.values().next().value);
            message(person.name, payload.text);
          }
        } else {
          // A retry may close the connection while the browser is applying an answer,
          // leaving that promise pending. Ack dispatch so the next poll can send the retry.
          rtc.receive(signal).catch(warn);
        }
        ack = signal.id;
      }
    },
  };
}
