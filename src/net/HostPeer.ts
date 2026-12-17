import { type GameToPhone, PEER, parsePhoneToGame, type PhoneToGame, type Signal } from "./protocol";

/** Makes the peer connection; returns null where WebRTC is not available. */
export type PeerFactory = () => RTCPeerConnection | null;

/** No STUN or TURN servers: the phone and the game are on the same Wi-Fi, so they connect directly. */
export const defaultPeerFactory: PeerFactory = () =>
  typeof RTCPeerConnection === "undefined" ? null : new RTCPeerConnection({ iceServers: [] });

/** Turn a browser ICE candidate into a setup message. */
export function candidateSignal(candidate: RTCIceCandidate): Signal {
  return {
    kind: "candidate",
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
  };
}

/**
 * The game page's end of the direct WebRTC link to the phone. The phone starts it (it sends
 * the offer and opens the data channel); this side answers. Setup messages travel through the
 * local server. Any failure just leaves the link closed, and input keeps using the WebSocket.
 */
export class HostPeer {
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  /** Setup messages are handled one at a time, in order (a candidate needs the offer first). */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly sendSignal: (signal: Signal) => void,
    private readonly onMessage: (message: PhoneToGame) => void,
    private readonly onOpenChange: (open: boolean) => void,
    private readonly create: PeerFactory = defaultPeerFactory,
  ) {}

  get isOpen(): boolean {
    return this.channel?.readyState === "open";
  }

  /** Send to the phone over the data channel. False if the channel is not open. */
  send(message: GameToPhone): boolean {
    if (!this.channel || this.channel.readyState !== "open") return false;
    this.channel.send(JSON.stringify(message));
    return true;
  }

  handleSignal(signal: Signal): void {
    this.queue = this.queue.then(() => this.process(signal)).catch(() => this.close());
  }

  close(): void {
    const wasOpen = this.isOpen;
    this.channel?.close();
    this.pc?.close();
    this.channel = null;
    this.pc = null;
    if (wasOpen) this.onOpenChange(false);
  }

  private async process(signal: Signal): Promise<void> {
    if (signal.kind === "offer") {
      // A new offer means the phone (re)started the link: drop any old one.
      this.close();
      const pc = this.create();
      if (!pc) return;
      this.pc = pc;
      pc.addEventListener("icecandidate", (event) => {
        if (event.candidate && event.candidate.candidate) this.sendSignal(candidateSignal(event.candidate));
      });
      pc.addEventListener("datachannel", (event) => {
        if (this.pc !== pc || event.channel.label !== PEER.channelLabel) {
          event.channel.close();
          return;
        }
        this.attach(event.channel);
      });
      pc.addEventListener("connectionstatechange", () => {
        if (this.pc === pc && (pc.connectionState === "failed" || pc.connectionState === "closed")) this.close();
      });
      await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (this.pc === pc) this.sendSignal({ kind: "answer", sdp: pc.localDescription?.sdp ?? answer.sdp ?? "" });
      return;
    }
    if (signal.kind === "candidate" && this.pc) {
      await this.pc.addIceCandidate({
        candidate: signal.candidate,
        sdpMid: signal.sdpMid,
        sdpMLineIndex: signal.sdpMLineIndex,
      });
    }
    // The game never sends an offer, so it never expects an answer: ignore one.
  }

  private attach(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.addEventListener("open", () => {
      if (this.channel === channel) this.onOpenChange(true);
    });
    channel.addEventListener("close", () => {
      if (this.channel !== channel) return;
      this.channel = null;
      this.onOpenChange(false);
    });
    channel.addEventListener("message", (event) => {
      if (this.channel !== channel || typeof event.data !== "string") return;
      const message = parsePhoneToGame(event.data);
      if (message) this.onMessage(message);
    });
    if (channel.readyState === "open") this.onOpenChange(true);
  }
}
