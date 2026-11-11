import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useSessionAlarmStore } from "./sessionAlarmStore";

beforeEach(() => {
  useSessionAlarmStore.setState({ armed: [], ringing: {} });
});

describe("sessionAlarmStore", () => {
  it("rings only armed threads and keeps them armed after a stop", () => {
    const store = useSessionAlarmStore.getState();
    store.startRinging("env:a", "Unarmed");
    expect(useSessionAlarmStore.getState().ringing).toEqual({});

    store.toggleArmed("env:a");
    store.startRinging("env:a", "Build");
    expect(useSessionAlarmStore.getState().ringing).toEqual({ "env:a": "Build" });

    store.stopAll();
    expect(useSessionAlarmStore.getState()).toMatchObject({ armed: ["env:a"], ringing: {} });
  });

  it("stops a thread's alarm when it is disarmed", () => {
    const store = useSessionAlarmStore.getState();
    store.toggleArmed("env:a");
    store.toggleArmed("env:b");
    store.startRinging("env:a", "A");
    store.startRinging("env:b", "B");

    store.toggleArmed("env:a");
    expect(useSessionAlarmStore.getState()).toMatchObject({
      armed: ["env:b"],
      ringing: { "env:b": "B" },
    });
  });
});
