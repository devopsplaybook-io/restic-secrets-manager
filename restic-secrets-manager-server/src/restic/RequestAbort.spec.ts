import { EventEmitter } from "events";
import type { IncomingMessage, ServerResponse } from "http";
import { RequestAbortSignal } from "./RequestAbort";

function fakeExchange(
  overrides: {
    reqDestroyed?: boolean;
    reqAborted?: boolean;
    resDestroyed?: boolean;
  } = {},
) {
  const req = new EventEmitter() as unknown as IncomingMessage;
  const res = new EventEmitter() as unknown as ServerResponse;
  Object.defineProperty(req, "destroyed", {
    value: overrides.reqDestroyed ?? false,
  });
  Object.defineProperty(req, "aborted", {
    value: overrides.reqAborted ?? false,
  });
  Object.defineProperty(res, "destroyed", {
    value: overrides.resDestroyed ?? false,
  });
  let ended = false;
  Object.defineProperty(res, "writableEnded", {
    get: () => ended,
  });
  return {
    req,
    res,
    finish: () => {
      ended = true;
      res.emit("close");
    },
  };
}

describe("RequestAbortSignal", () => {
  it("should abort when the response closes before it is complete", () => {
    const { req, res } = fakeExchange();
    const signal = RequestAbortSignal(req, res);

    expect(signal.aborted).toBe(false);
    res.emit("close");
    expect(signal.aborted).toBe(true);
  });

  it("should not abort when the response completed normally", () => {
    const { req, res, finish } = fakeExchange();
    const signal = RequestAbortSignal(req, res);

    finish();
    expect(signal.aborted).toBe(false);
  });

  it("should abort immediately when the request was aborted", () => {
    const { req, res } = fakeExchange({ reqAborted: true });
    expect(RequestAbortSignal(req, res).aborted).toBe(true);
  });

  it("should abort immediately when the response socket was destroyed", () => {
    const { req, res } = fakeExchange({ resDestroyed: true });
    expect(RequestAbortSignal(req, res).aborted).toBe(true);
  });

  // Node auto-destroys the request stream once a POST body has been consumed:
  // a destroyed request is not a client disconnect.
  it("should not abort when only the request body stream was consumed", () => {
    const { req, res } = fakeExchange({ reqDestroyed: true });
    expect(RequestAbortSignal(req, res).aborted).toBe(false);
  });
});
