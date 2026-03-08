// SIP Call Router — Stateful SIP Proxy
// Handles INVITE, BYE, ACK, CANCEL, OPTIONS forwarding between endpoints

import {
  type SIPRequest,
  type SIPResponse,
  type SIPMessage,
  getHeader,
  getHeaders,
  setHeader,
  addHeader,
  prependHeader,
  removeHeader,
  createResponse,
  parseNameAddr,
  parseVia,
  serializeVia,
  parseURI,
  serializeURI,
  generateBranch,
  generateTag,
  cloneMessage,
} from "./parser";
import type { Transport, RemoteInfo } from "./transport";
import type { Registrar } from "./registrar";
import type { DialogManager, Dialog } from "./dialog";
import type { FlowConfig } from "../call/config";
import { hasFlowExtension, getFlowExtension } from "../call/config";
import { createCallSession, type CallSession } from "../call/session";
import { executeFlow, executeDetachedFlow } from "../call/executor";
import { parseSDP, generateSDP } from "../media/sdp";
import { createRTPSession, type RTPSession } from "../media/rtp";
import type { EventBus } from "../api/events";

export interface Router {
  handleRequest(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void;
  handleResponse(
    response: SIPResponse,
    remote: RemoteInfo,
    transport: Transport
  ): void;
  setFlowConfig(config: FlowConfig | undefined): void;
  getActiveSessionCount(): number;
  hangupSession(callId: string): boolean;
}

export function createRouter(
  registrar: Registrar,
  dialogManager: DialogManager,
  serverHost: string,
  serverPort: number,
  flowConfig?: FlowConfig,
  eventBus?: EventBus
): Router {
  // Active flow sessions indexed by Call-ID
  const activeSessions = new Map<string, CallSession>();
  // Track which extension number each flow session is for (for onHangup lookup)
  const sessionExtensions = new Map<string, string>();
  let currentFlowConfig = flowConfig;

  // Bridge call state (transfer to registered phone)
  const bridgeResponseHandlers = new Map<string, (response: SIPResponse) => void>();
  const activeBridges = new Map<string, {
    calleeRTP: RTPSession;
    calleeRemote: RemoteInfo;
    fromHeader: string;
    toHeader: string;
    cseq: number;
    cleanup: () => void;
  }>();

  // Map proxied branch → { originalBranch, originalRemote, dialog }
  // This lets us correlate responses from the callee back to the caller
  const proxyMap = new Map<
    string,
    {
      callerBranch: string;
      callerRemote: RemoteInfo;
      calleeBranch: string;
      calleeRemote: RemoteInfo;
      callId: string;
    }
  >();

  function handleRequest(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    switch (request.method) {
      case "INVITE":
        handleInvite(request, remote, transport);
        break;
      case "ACK":
        handleAck(request, remote, transport);
        break;
      case "BYE":
        handleBye(request, remote, transport);
        break;
      case "CANCEL":
        handleCancel(request, remote, transport);
        break;
      case "OPTIONS":
        handleOptions(request, remote, transport);
        break;
      case "INFO":
        handleInfo(request, remote, transport);
        break;
      default:
        // Unknown method — respond 405
        const resp = createResponse(request, 405, "Method Not Allowed");
        setHeader(resp, "Allow", "INVITE, ACK, BYE, CANCEL, OPTIONS, REGISTER, INFO");
        addToTag(resp);
        transport.send(resp, remote);
    }
  }

  function handleInvite(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    // 1. Extract target user from Request-URI
    const targetUri = parseURI(request.uri);
    const targetUser = targetUri.user;

    if (!targetUser) {
      const resp = createResponse(request, 400, "Bad Request");
      addToTag(resp);
      transport.send(resp, remote);
      return;
    }

    // 2. Check if this is a flow extension
    if (currentFlowConfig && hasFlowExtension(currentFlowConfig, targetUser)) {
      handleFlowInvite(request, remote, transport, targetUser);
      return;
    }

    // 3. Look up target in registrar
    const registration = registrar.lookupByUser(targetUser);
    if (!registration) {
      console.log(`[router] INVITE: user ${targetUser} not found`);
      const resp = createResponse(request, 404, "Not Found");
      addToTag(resp);
      transport.send(resp, remote);
      return;
    }

    // 3. Send 100 Trying to caller
    const trying = createResponse(request, 100, "Trying");
    addToTag(trying);
    fixViaReceived(trying, remote);
    transport.send(trying, remote);

    // 4. Get caller's Via branch
    const callerVia = getHeader(request, "Via");
    if (!callerVia) return;
    const callerViaInfo = parseVia(callerVia);
    const callerBranch = callerViaInfo.params["branch"] as string;

    // 5. Prepare the forwarded INVITE
    const forwarded = cloneMessage(request) as SIPRequest;

    // 6. Add our Via header at the top
    const ourBranch = generateBranch();
    const ourVia = `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${ourBranch};rport`;
    prependHeader(forwarded, "Via", ourVia);

    // 7. Add Record-Route so subsequent requests route through us
    const recordRoute = `<sip:${serverHost}:${serverPort};lr>`;
    prependHeader(forwarded, "Record-Route", recordRoute);

    // 8. Rewrite Request-URI to the registered contact
    forwarded.uri = registration.contactUri;

    // 9. Decrement Max-Forwards
    const maxFwd = parseInt(getHeader(request, "Max-Forwards") || "70", 10);
    setHeader(forwarded, "Max-Forwards", (maxFwd - 1).toString());

    // 10. Determine where to send
    const calleeRemote: RemoteInfo = {
      address: registration.contactAddress,
      port: registration.contactPort,
    };

    // 11. Track the proxy mapping
    const callId = getHeader(request, "Call-ID") || "";
    proxyMap.set(ourBranch, {
      callerBranch,
      callerRemote: remote,
      calleeBranch: ourBranch,
      calleeRemote,
      callId,
    });

    // Also index by caller branch for ACK/BYE lookup
    proxyMap.set(callerBranch, {
      callerBranch,
      callerRemote: remote,
      calleeBranch: ourBranch,
      calleeRemote,
      callId,
    });

    // 12. Extract From tag for dialog
    const fromHeader = getHeader(request, "From") || "";
    const fromAddr = parseNameAddr(fromHeader);
    const fromTag = (fromAddr.params["tag"] as string) || "";

    // Create early dialog (toTag will be added when we get a response)
    dialogManager.createDialog({
      callId,
      fromTag,
      toTag: "", // Not known yet
      state: "early",
      callerBranch,
      calleeBranch: ourBranch,
      callerAddress: remote.address,
      callerPort: remote.port,
      calleeAddress: registration.contactAddress,
      calleePort: registration.contactPort,
      callerUri: getHeader(request, "Contact") || request.uri,
      calleeUri: registration.contactUri,
    });

    // 13. Create transaction
    dialogManager.createTransaction(ourBranch, "INVITE");

    // Emit call:start for proxy call
    eventBus?.emit("call:start", {
      callId,
      caller: fromAddr.uri.user || "unknown",
      extension: targetUser,
      type: "proxy",
    });

    console.log(
      `[router] INVITE: ${fromAddr.uri.user || "?"} → ${targetUser} (forwarding to ${registration.contactAddress}:${registration.contactPort})`
    );

    // 14. Forward INVITE to callee
    transport.send(forwarded, calleeRemote);
  }

  function handleResponse(
    response: SIPResponse,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    // 1. Get the top Via — it should be ours
    const vias = getHeaders(response, "Via");
    if (vias.length === 0) return;

    const topVia = parseVia(vias[0]);
    const topBranch = topVia.params["branch"] as string;

    // Check if the top Via is ours
    if (topVia.host === serverHost && (topVia.port || 5060) === serverPort) {
      // 2. Peel off our Via
      const newVias = vias.slice(1);
      response.headers.set("Via", newVias);
      if (newVias.length === 0) {
        removeHeader(response, "Via");
      }

      // 2b. Check if this is a bridge response (transfer to registered phone)
      const bridgeHandler = bridgeResponseHandlers.get(topBranch);
      if (bridgeHandler) {
        bridgeHandler(response);
        return;
      }

      // 3. Look up the proxy mapping to find the caller
      const mapping = proxyMap.get(topBranch);
      if (!mapping) {
        // Stale retransmission after dialog terminated — silently ignore
        return;
      }

      // 4. Update dialog state based on response code
      const callId = getHeader(response, "Call-ID") || "";
      const dialog = dialogManager.findDialogByCallId(callId);

      if (dialog) {
        if (response.statusCode >= 100 && response.statusCode < 200) {
          // Provisional — keep early state
          // Extract To tag if present and dialog doesn't have one yet
          if (!dialog.toTag) {
            const toHeader = getHeader(response, "To") || "";
            const toAddr = parseNameAddr(toHeader);
            const toTag = toAddr.params["tag"] as string;
            if (toTag) {
              dialog.toTag = toTag;
              // Re-create the dialog ID with the new toTag
            }
          }
        } else if (response.statusCode >= 200 && response.statusCode < 300) {
          // Success — dialog confirmed
          if (!dialog.toTag) {
            const toHeader = getHeader(response, "To") || "";
            const toAddr = parseNameAddr(toHeader);
            dialog.toTag = (toAddr.params["tag"] as string) || "";
          }
          if (dialog.state !== "confirmed") {
            dialogManager.updateDialogState(dialog, "confirmed");
          }
        } else if (response.statusCode >= 300) {
          // Error — dialog terminated
          dialogManager.updateDialogState(dialog, "terminated");
          // Clean up proxy mapping
          proxyMap.delete(mapping.callerBranch);
          proxyMap.delete(mapping.calleeBranch);
        }
      }

      // 5. Fix Via received/rport on the remaining top Via for the caller
      fixViaReceived(response, mapping.callerRemote);

      console.log(
        `[router] Response ${response.statusCode} ${response.reasonPhrase} → ${mapping.callerRemote.address}:${mapping.callerRemote.port}`
      );

      // 6. Forward response to caller
      transport.send(response, mapping.callerRemote);
    } else {
      // Via is not ours — this shouldn't happen in normal proxy operation
      console.log(
        `[router] Response with unexpected top Via: ${topVia.host}:${topVia.port}`
      );
    }
  }

  function handleAck(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    const callId = getHeader(request, "Call-ID") || "";

    // Absorb ACK for flow sessions (server is the UAS)
    if (activeSessions.has(callId)) return;

    const dialog = dialogManager.findDialogByCallId(callId);

    if (!dialog) {
      console.log(`[router] ACK: no dialog for Call-ID ${callId}`);
      return;
    }

    // Determine which leg sent the ACK and forward to the other
    const forwarded = cloneMessage(request) as SIPRequest;
    let targetRemote: RemoteInfo;

    if (isFromCaller(request, dialog)) {
      // ACK from caller → forward to callee
      targetRemote = {
        address: dialog.calleeAddress,
        port: dialog.calleePort,
      };
      forwarded.uri = dialog.calleeUri;
    } else {
      // ACK from callee → forward to caller
      targetRemote = {
        address: dialog.callerAddress,
        port: dialog.callerPort,
      };
      forwarded.uri = dialog.callerUri;
    }

    // Add our Via
    const ourBranch = generateBranch();
    const ourVia = `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${ourBranch};rport`;
    prependHeader(forwarded, "Via", ourVia);

    // Decrement Max-Forwards
    const maxFwd = parseInt(getHeader(request, "Max-Forwards") || "70", 10);
    setHeader(forwarded, "Max-Forwards", (maxFwd - 1).toString());

    console.log(
      `[router] ACK: forwarding to ${targetRemote.address}:${targetRemote.port}`
    );
    transport.send(forwarded, targetRemote);
  }

  function handleBye(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    const callId = getHeader(request, "Call-ID") || "";

    // Handle BYE for bridge sessions (transfer to registered phone)
    const bridge = activeBridges.get(callId);
    if (bridge) {
      const byeOk = createResponse(request, 200, "OK");
      addToTag(byeOk);
      fixViaReceived(byeOk, remote);
      transport.send(byeOk, remote);
      console.log(`[router] BYE: bridge call ${callId} ended by callee`);
      bridge.cleanup();
      return;
    }

    // Handle BYE for flow sessions
    const flowSession = activeSessions.get(callId);
    if (flowSession) {
      const byeOk = createResponse(request, 200, "OK");
      addToTag(byeOk);
      fixViaReceived(byeOk, remote);
      transport.send(byeOk, remote);
      const extNumber = sessionExtensions.get(callId);
      const callContext = { ...flowSession.context };
      flowSession.cleanup();
      activeSessions.delete(callId);
      sessionExtensions.delete(callId);
      eventBus?.emit("call:end", { callId, type: "flow" });
      if (extNumber) runOnHangupFlow(extNumber, callContext);
      console.log(`[router] BYE: flow session ${callId} ended by caller`);
      return;
    }

    const dialog = dialogManager.findDialogByCallId(callId);

    if (!dialog) {
      console.log(`[router] BYE: no dialog for Call-ID ${callId}`);
      const resp = createResponse(request, 481, "Call/Transaction Does Not Exist");
      addToTag(resp);
      transport.send(resp, remote);
      return;
    }

    // Send 200 OK for the BYE to the sender
    const byeOk = createResponse(request, 200, "OK");
    addToTag(byeOk);
    fixViaReceived(byeOk, remote);
    transport.send(byeOk, remote);

    // Forward BYE to the other leg
    const forwarded = cloneMessage(request) as SIPRequest;
    let targetRemote: RemoteInfo;

    if (isFromCaller(request, dialog)) {
      targetRemote = {
        address: dialog.calleeAddress,
        port: dialog.calleePort,
      };
      forwarded.uri = dialog.calleeUri;
    } else {
      targetRemote = {
        address: dialog.callerAddress,
        port: dialog.callerPort,
      };
      forwarded.uri = dialog.callerUri;
    }

    // Add our Via
    const ourBranch = generateBranch();
    const ourVia = `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${ourBranch};rport`;
    prependHeader(forwarded, "Via", ourVia);

    // Decrement Max-Forwards
    const maxFwd = parseInt(getHeader(request, "Max-Forwards") || "70", 10);
    setHeader(forwarded, "Max-Forwards", (maxFwd - 1).toString());

    console.log(
      `[router] BYE: forwarding to ${targetRemote.address}:${targetRemote.port}`
    );
    transport.send(forwarded, targetRemote);

    // Terminate dialog
    dialogManager.updateDialogState(dialog, "terminated");
    eventBus?.emit("call:end", { callId, type: "proxy" });

    // Clean up proxy mapping
    proxyMap.delete(dialog.callerBranch);
    proxyMap.delete(dialog.calleeBranch);
  }

  function handleCancel(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    const callId = getHeader(request, "Call-ID") || "";
    const dialog = dialogManager.findDialogByCallId(callId);

    // Send 200 OK for the CANCEL itself
    const cancelOk = createResponse(request, 200, "OK");
    addToTag(cancelOk);
    fixViaReceived(cancelOk, remote);
    transport.send(cancelOk, remote);

    // Handle CANCEL for flow sessions
    const cancelFlowSession = activeSessions.get(callId);
    if (cancelFlowSession) {
      const extNumber = sessionExtensions.get(callId);
      const callContext = { ...cancelFlowSession.context };
      cancelFlowSession.cleanup();
      activeSessions.delete(callId);
      sessionExtensions.delete(callId);
      eventBus?.emit("call:end", { callId, type: "flow" });
      if (extNumber) runOnHangupFlow(extNumber, callContext);
      console.log(`[router] CANCEL: flow session ${callId} cancelled`);
      return;
    }

    if (!dialog) {
      console.log(`[router] CANCEL: no dialog for Call-ID ${callId}`);
      return;
    }

    // Forward CANCEL to the other leg
    // RFC 3261 §9.1: CANCEL must have the same branch as the INVITE it cancels
    const fromCaller = isFromCaller(request, dialog);
    let targetRemote: RemoteInfo;
    let matchingBranch: string;

    if (fromCaller) {
      targetRemote = {
        address: dialog.calleeAddress,
        port: dialog.calleePort,
      };
      // Use the branch we used when forwarding the INVITE to the callee
      matchingBranch = dialog.calleeBranch;
    } else {
      targetRemote = {
        address: dialog.callerAddress,
        port: dialog.callerPort,
      };
      matchingBranch = dialog.callerBranch;
    }

    // Build a new CANCEL with the matching branch (not cloned from the caller's CANCEL)
    const cancel: SIPRequest = {
      type: "request",
      method: "CANCEL",
      uri: fromCaller ? dialog.calleeUri : dialog.callerUri,
      version: "SIP/2.0",
      headers: new Map(),
      body: "",
    };

    // Via must use the same branch as the original INVITE we sent
    const cancelVia = `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${matchingBranch};rport`;
    setHeader(cancel, "Via", cancelVia);

    // Copy dialog-identifying headers from the original request
    setHeader(cancel, "Call-ID", callId);
    setHeader(cancel, "From", getHeader(request, "From") || "");
    setHeader(cancel, "To", getHeader(request, "To") || "");

    // CSeq must match the INVITE's CSeq number but with method CANCEL
    const cseqHeader = getHeader(request, "CSeq") || "";
    const cseqNum = cseqHeader.split(" ")[0] || "1";
    setHeader(cancel, "CSeq", `${cseqNum} CANCEL`);
    setHeader(cancel, "Max-Forwards", "70");
    setHeader(cancel, "Content-Length", "0");

    console.log(
      `[router] CANCEL: forwarding to ${targetRemote.address}:${targetRemote.port} (branch=${matchingBranch})`
    );
    transport.send(cancel, targetRemote);

    // Terminate dialog
    dialogManager.updateDialogState(dialog, "terminated");
    eventBus?.emit("call:end", { callId, type: "proxy" });
    proxyMap.delete(dialog.callerBranch);
    proxyMap.delete(dialog.calleeBranch);
  }

  function handleOptions(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    const resp = createResponse(request, 200, "OK");
    setHeader(resp, "Allow", "INVITE, ACK, BYE, CANCEL, OPTIONS, REGISTER, INFO");
    setHeader(resp, "Accept", "application/sdp");
    setHeader(resp, "User-Agent", "Switchboard/0.1.0");
    addToTag(resp);
    fixViaReceived(resp, remote);
    transport.send(resp, remote);
  }

  // ─── SIP INFO (DTMF) ───────────────────────────────────────────────────

  function handleInfo(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    const callId = getHeader(request, "Call-ID") || "";
    const session = activeSessions.get(callId);

    if (!session) {
      // Not a flow session — respond 481
      const resp = createResponse(request, 481, "Call/Transaction Does Not Exist");
      addToTag(resp);
      transport.send(resp, remote);
      return;
    }

    // Send 200 OK for the INFO
    const ok = createResponse(request, 200, "OK");
    addToTag(ok);
    fixViaReceived(ok, remote);
    transport.send(ok, remote);

    // Parse DTMF from body
    const contentType = (getHeader(request, "Content-Type") || "").toLowerCase();
    const body = request.body.trim();

    let digit: string | null = null;

    if (contentType.includes("application/dtmf-relay")) {
      // Format: Signal=1\r\nDuration=160
      const signalMatch = body.match(/Signal\s*=\s*(\S+)/i);
      if (signalMatch) digit = signalMatch[1];
    } else if (contentType.includes("application/dtmf")) {
      // Simple format: just the digit
      digit = body.charAt(0) || null;
    }

    if (digit) {
      console.log(`[router] INFO DTMF: "${digit}" for flow session ${callId}`);
      eventBus?.emit("call:dtmf", { callId, digit, method: "sip-info" });
      session.receiveDTMF(digit);
    }
  }

  // ─── Flow Session Handling ──────────────────────────────────────────────

  async function handleFlowInvite(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport,
    targetUser: string
  ): Promise<void> {
    const callId = getHeader(request, "Call-ID") || "";

    // Handle INVITE retransmission
    if (activeSessions.has(callId)) {
      console.log(`[router] INVITE retransmission for flow session ${callId}`);
      return;
    }

    // 1. Send 100 Trying
    const trying = createResponse(request, 100, "Trying");
    addToTag(trying);
    fixViaReceived(trying, remote);
    transport.send(trying, remote);

    try {
      // 2. Create call session
      const session = await createCallSession({
        invite: request,
        callerRemote: remote,
        transport,
        serverHost,
        serverPort,
      });

      // 3. Store in active sessions
      activeSessions.set(callId, session);
      sessionExtensions.set(callId, targetUser);

      // 4. Register hangup handler for cleanup
      session.onHangup(() => {
        const extNum = sessionExtensions.get(callId);
        const callCtx = { ...session.context };
        activeSessions.delete(callId);
        sessionExtensions.delete(callId);
        eventBus?.emit("call:end", { callId, type: "flow" });
        if (extNum) runOnHangupFlow(extNum, callCtx);
      });

      // 5. Answer the call (sends 200 OK with SDP)
      await session.answer();

      if (session.state === "ended") return;

      // Emit call:start event
      const callerFrom = parseNameAddr(getHeader(request, "From") || "");
      eventBus?.emit("call:start", {
        callId,
        caller: callerFrom.uri.user || "unknown",
        extension: targetUser,
        type: "flow",
      });

      // 6. Execute the flow (fire-and-forget)
      const ext = getFlowExtension(currentFlowConfig!, targetUser)!;
      const fromAddr = parseNameAddr(getHeader(request, "From") || "");
      console.log(
        `[router] Flow call: ${fromAddr.uri.user || "?"} → ${targetUser} (${ext.name})`
      );

      executeFlow(ext.flow, {
          session,
          config: currentFlowConfig!,
          eventBus,
          bridgeToPhone: (targetUser) => bridgeToPhone(session, targetUser, transport),
        })
        .then(() => {
          if (session.state === "active") {
            session.hangup();
          }
        })
        .catch((err) => {
          console.error(`[router] Flow execution error for ${callId}:`, err);
          if (session.state !== "ended") {
            session.cleanup();
            activeSessions.delete(callId);
          }
        });
    } catch (err) {
      console.error(`[router] Failed to create flow session for ${callId}:`, err);
      const resp = createResponse(request, 500, "Internal Server Error");
      addToTag(resp);
      fixViaReceived(resp, remote);
      transport.send(resp, remote);
      activeSessions.delete(callId);
    }
  }

  // ─── Bridge to Registered Phone ─────────────────────────────────────────

  /**
   * Bridge a flow session's audio to a registered phone.
   * Returns true if the bridge was established and has now ended,
   * false if the phone is offline or rejected the call.
   */
  async function bridgeToPhone(
    session: CallSession,
    targetUser: string,
    transport: Transport
  ): Promise<boolean> {
    // 1. Look up registration
    const reg = registrar.lookupByUser(targetUser);
    if (!reg) {
      console.log(`[router] Bridge: ${targetUser} not registered, skipping`);
      return false;
    }

    // 2. Get media info from the flow session
    const mediaInfo = session.getMediaInfo();
    if (!mediaInfo) {
      console.log(`[router] Bridge: no active media to bridge`);
      return false;
    }

    // 3. Create RTP session for callee leg
    const calleeRTP = await createRTPSession();

    // 4. Build INVITE for callee — offer both G.711 codecs + telephone-event
    const calleeSDP = generateSDP(
      serverHost,
      calleeRTP.localPort,
      [
        { payloadType: 0, name: "PCMU", clockRate: 8000 },
        { payloadType: 8, name: "PCMA", clockRate: 8000 },
      ],
      101 // telephone-event
    );

    const bridgeCallId = `bridge-${Date.now()}-${Math.random().toString(36).slice(2)}@${serverHost}`;
    const branch = generateBranch();
    const fromTag = generateTag();
    const cseq = 1;
    const calleeRemote: RemoteInfo = { address: reg.contactAddress, port: reg.contactPort };

    const invite: SIPRequest = {
      type: "request", method: "INVITE", uri: reg.contactUri,
      version: "SIP/2.0", headers: new Map(), body: calleeSDP,
    };
    setHeader(invite, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${branch};rport`);
    setHeader(invite, "From", `<sip:${session.calledNumber}@${serverHost}>;tag=${fromTag}`);
    setHeader(invite, "To", `<${reg.contactUri}>`);
    setHeader(invite, "Call-ID", bridgeCallId);
    setHeader(invite, "CSeq", `${cseq} INVITE`);
    setHeader(invite, "Contact", `<sip:${session.calledNumber}@${serverHost}:${serverPort}>`);
    setHeader(invite, "Max-Forwards", "70");
    setHeader(invite, "Content-Type", "application/sdp");
    setHeader(invite, "Content-Length", Buffer.byteLength(calleeSDP, "utf-8").toString());

    const fromHeader = getHeader(invite, "From") || "";

    return new Promise<boolean>((resolve) => {
      let bridgeActive = false;
      let resolved = false;

      const cleanupBridge = () => {
        if (resolved) return;
        resolved = true;
        bridgeResponseHandlers.delete(branch);
        activeBridges.delete(bridgeCallId);
        calleeRTP.close();
        clearTimeout(timeout);
      };

      // Timeout: cancel if callee doesn't answer in 30s
      const timeout = setTimeout(() => {
        if (!bridgeActive && !resolved) {
          console.log(`[router] Bridge: timeout waiting for ${targetUser}`);
          const cancel: SIPRequest = {
            type: "request", method: "CANCEL", uri: reg.contactUri,
            version: "SIP/2.0", headers: new Map(), body: "",
          };
          setHeader(cancel, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${branch};rport`);
          setHeader(cancel, "Call-ID", bridgeCallId);
          setHeader(cancel, "From", fromHeader);
          setHeader(cancel, "To", getHeader(invite, "To") || "");
          setHeader(cancel, "CSeq", `${cseq} CANCEL`);
          setHeader(cancel, "Max-Forwards", "70");
          setHeader(cancel, "Content-Length", "0");
          transport.send(cancel, calleeRemote);
          cleanupBridge();
          resolve(false);
        }
      }, 30_000);

      // If caller hangs up during bridge, send BYE to callee
      session.onHangup(() => {
        if (resolved) return;
        if (bridgeActive) {
          const bridgeInfo = activeBridges.get(bridgeCallId);
          const bye: SIPRequest = {
            type: "request", method: "BYE", uri: reg.contactUri,
            version: "SIP/2.0", headers: new Map(), body: "",
          };
          setHeader(bye, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${generateBranch()};rport`);
          setHeader(bye, "Call-ID", bridgeCallId);
          setHeader(bye, "From", fromHeader);
          setHeader(bye, "To", bridgeInfo?.toHeader || getHeader(invite, "To") || "");
          setHeader(bye, "CSeq", `${cseq + 1} BYE`);
          setHeader(bye, "Max-Forwards", "70");
          setHeader(bye, "Content-Length", "0");
          transport.send(bye, calleeRemote);
          console.log(`[router] Bridge: caller hung up, sending BYE to ${targetUser}`);
        } else {
          // Caller hung up before callee answered — send CANCEL
          const cancel: SIPRequest = {
            type: "request", method: "CANCEL", uri: reg.contactUri,
            version: "SIP/2.0", headers: new Map(), body: "",
          };
          setHeader(cancel, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${branch};rport`);
          setHeader(cancel, "Call-ID", bridgeCallId);
          setHeader(cancel, "From", fromHeader);
          setHeader(cancel, "To", getHeader(invite, "To") || "");
          setHeader(cancel, "CSeq", `${cseq} CANCEL`);
          setHeader(cancel, "Max-Forwards", "70");
          setHeader(cancel, "Content-Length", "0");
          transport.send(cancel, calleeRemote);
        }
        cleanupBridge();
        resolve(bridgeActive);
      });

      // Handle responses from callee
      bridgeResponseHandlers.set(branch, (response) => {
        if (response.statusCode >= 100 && response.statusCode < 200) {
          return; // Provisional — ignore
        }

        if (response.statusCode === 200) {
          bridgeActive = true;
          clearTimeout(timeout);

          // Parse callee's SDP
          const calleeSdp = parseSDP(response.body);
          const calleeRTPAddress = calleeSdp.ip;
          const calleeRTPPort = calleeSdp.port;
          const toHeader = getHeader(response, "To") || "";

          // Store bridge for BYE handling
          activeBridges.set(bridgeCallId, {
            calleeRTP,
            calleeRemote,
            fromHeader,
            toHeader,
            cseq,
            cleanup: () => {
              cleanupBridge();
              resolve(true);
            },
          });

          // Send ACK
          const ack: SIPRequest = {
            type: "request", method: "ACK", uri: reg.contactUri,
            version: "SIP/2.0", headers: new Map(), body: "",
          };
          setHeader(ack, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${generateBranch()};rport`);
          setHeader(ack, "Call-ID", bridgeCallId);
          setHeader(ack, "From", fromHeader);
          setHeader(ack, "To", toHeader);
          setHeader(ack, "CSeq", `${cseq} ACK`);
          setHeader(ack, "Max-Forwards", "70");
          setHeader(ack, "Content-Length", "0");
          transport.send(ack, calleeRemote);

          // Set up bidirectional RTP forwarding
          // Caller → Callee
          mediaInfo.rtpSession.onPacket((packet) => {
            if (resolved) return;
            calleeRTP.send(packet, calleeRTPAddress, calleeRTPPort);
          });
          // Callee → Caller
          calleeRTP.onPacket((packet) => {
            if (resolved) return;
            mediaInfo.rtpSession.send(packet, mediaInfo.callerAddress, mediaInfo.callerPort);
          });

          console.log(`[router] Bridge active: flow session → ${targetUser} (${calleeRTPAddress}:${calleeRTPPort})`);
          bridgeResponseHandlers.delete(branch);
          return;
        }

        // Error response (3xx-6xx)
        console.log(`[router] Bridge: ${targetUser} rejected with ${response.statusCode}`);
        cleanupBridge();
        resolve(false);
      });

      // Send the INVITE
      console.log(`[router] Bridge: sending INVITE to ${targetUser} at ${reg.contactAddress}:${reg.contactPort}`);
      transport.send(invite, calleeRemote);
    });
  }

  /**
   * Run the onHangup detached flow for an extension, if configured.
   * Fire-and-forget — errors are logged but don't affect call teardown.
   */
  function runOnHangupFlow(extensionNumber: string, callContext: Record<string, any>): void {
    if (!currentFlowConfig) return;
    const ext = getFlowExtension(currentFlowConfig, extensionNumber);
    if (!ext?.onHangup || ext.onHangup.length === 0) return;

    console.log(`[router] Running onHangup flow for extension ${extensionNumber}`);
    executeDetachedFlow(ext.onHangup, callContext, eventBus).catch((err) => {
      console.error(`[router] onHangup flow error for ${extensionNumber}:`, err);
    });
  }

  // ─── Helpers ────────────────────────────────────────────────────────────

  function isFromCaller(request: SIPRequest, dialog: Dialog): boolean {
    // Match on From tag — reliable across different source ports/NAT
    const fromHeader = getHeader(request, "From") || "";
    const fromAddr = parseNameAddr(fromHeader);
    const fromTag = (fromAddr.params["tag"] as string) || "";
    return fromTag === dialog.fromTag;
  }

  function addToTag(resp: SIPResponse): void {
    const toHeader = getHeader(resp, "To");
    if (toHeader && !toHeader.includes(";tag=")) {
      setHeader(resp, "To", `${toHeader};tag=${generateTag()}`);
    }
  }

  /**
   * Add received= and rport= params to the top Via header
   * based on the actual packet source address (NAT traversal)
   */
  function fixViaReceived(msg: SIPMessage, remote: RemoteInfo): void {
    const vias = getHeaders(msg, "Via");
    if (vias.length === 0) return;

    const topVia = vias[0];
    const viaInfo = parseVia(topVia);

    // Set received if the Via host doesn't match the packet source
    if (viaInfo.host !== remote.address) {
      viaInfo.params["received"] = remote.address;
    }

    // Set rport to actual source port if rport param is present
    if ("rport" in viaInfo.params) {
      viaInfo.params["rport"] = remote.port.toString();
    }

    // Replace the top Via
    vias[0] = serializeVia(viaInfo);
    msg.headers.set("Via", vias);
  }

  function setFlowConfig(config: FlowConfig | undefined): void {
    currentFlowConfig = config;
  }

  function getActiveSessionCount(): number {
    return activeSessions.size;
  }

  function hangupSession(callId: string): boolean {
    const session = activeSessions.get(callId);
    if (!session) return false;
    const extNumber = sessionExtensions.get(callId);
    const callContext = { ...session.context };
    session.hangup();
    activeSessions.delete(callId);
    sessionExtensions.delete(callId);
    if (extNumber) runOnHangupFlow(extNumber, callContext);
    return true;
  }

  return {
    handleRequest,
    handleResponse,
    setFlowConfig,
    getActiveSessionCount,
    hangupSession,
  };
}
