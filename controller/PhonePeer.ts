import { candidateSignal, defaultPeerFactory, type PeerFactory } from "../src/net/HostPeer";
import { PEER, parseGameToPhone, type Signal } from "../src/net/protocol";

/**
 * The phone's end of the direct WebRTC link to the game. After pairing, the phone opens an
 * unordered, no-resend data channel ("drive") and sends an offer through the local server.
 * If the channel is not open within PEER.connectTimeoutMs, the phone gives up on it and keeps
 * sending over the WebSocket.
 */
export class PhonePeer {
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private timeout: number | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly sendSignal: (signal: Signal) => void,
    private readonly onOpenChange: (open: boolean) => void,
    private readonly onPing: (t: number) => void,
    private readonly create: PeerFactory = defaultPeerFactory,
  ) {}

  get isOpen(): boolean {
    return this.channel?.readyState === "open";
  }

  /** Send text over the data channel. False if it is not open (use the WebSocket instead). */
  send(text: string): boolean {
    if (!this.channel || this.channel.readyState !== "open") return false;
    this.channel.send(text);
    return true;
  }

  start(): void {
    this.close();
    const pc = this.create();
    if (!pc) return;
    this.pc = pc;
    const channel = pc.createDataChannel(PEER.channelLabel, { ordered: false, maxRetransmits: 0 });
    this.channel = channel;
    channel.addEventListener("open", () => {
      if (this.channel !== channel) return;
      this.clearTimeout();
      this.onOpenChange(true);
    });
    channel.addEventListener("close", () => {
      if (this.channel !== channel) return;
      this.close();
    });
    channel.addEventListener("message", (event) => {
      if (this.channel !== channel || typeof event.data !== "string") return;
      const ping = parseGameToPhone(event.data);
      if (ping) this.onPing(ping.t);
    });
    pc.addEventListener("icecandidate", (event) => {
      if (this.pc === pc && event.candidate && event.candidate.candidate) this.sendSignal(candidateSignal(event.candidate));
    });
    pc.addEventListener("connectionstatechange", () => {
      if (this.pc === pc && (pc.connectionState === "failed" || pc.connectionState === "closed")) this.close();
    });
    this.timeout = window.setTimeout(() => {
      if (this.pc === pc && !this.isOpen) this.close();
    }, PEER.connectTimeoutMs);

    this.queue = this.queue
      .then(async () => {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (this.pc === pc) this.sendSignal({ kind: "offer", sdp: pc.localDescription?.sdp ?? offer.sdp ?? "" });
      })
      .catch(() => this.close());
  }

  handleSignal(signal: Signal): void {
    const pc = this.pc;
    if (!pc) return;
    this.queue = this.queue
      .then(async () => {
        if (this.pc !== pc) return;
        if (signal.kind === "answer") {
          await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
        } else if (signal.kind === "candidate") {
          await pc.addIceCandidate({
            candidate: signal.candidate,
            sdpMid: signal.sdpMid,
            sdpMLineIndex: signal.sdpMLineIndex,
          });
        }
        // The phone makes the offer, so it never expects one: ignore it.
      })
      .catch(() => this.close());
  }

  close(): void {
    const wasOpen = this.isOpen;
    this.clearTimeout();
    const { channel, pc } = this;
    this.channel = null;
    this.pc = null;
    channel?.close();
    pc?.close();
    if (wasOpen) this.onOpenChange(false);
  }

  private clearTimeout(): void {
    if (this.timeout !== null) window.clearTimeout(this.timeout);
    this.timeout = null;
  }
}
