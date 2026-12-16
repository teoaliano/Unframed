import { describe, expect, it } from "vitest";
import type { ScreenStep } from "@unframed/contracts";
import { branchChip, listening, newRecording, recordingLabel, recordStep, RECORDING_FULL, RECORDING_STARTING, carryUnframedParams, checkSavedState, checkSeed, SCREEN_SEED_MAX, followNavigation, checkMocks, checkSteps, describeStep, stepFailure, STEP_REASON_MAX, matchMock, NO_TARGET, screenBridgeSource, screenLabel, screenLabelParts, SCREEN_STEPS_MAX, stateRoute, takeStateParam } from "../src/index.ts";

describe("a Screen's steps", () => {
  it("take click, type, press, hover, wait and scroll, each aimed at a target", () => {
    const steps = [
      { action: "click", target: { role: "button", name: "Generate" } },
      { action: "type", target: { role: "textbox", name: "Prompt" }, text: "a red fox" },
      { action: "press", key: "Enter" },
      { action: "hover", target: { text: "Settings" } },
      { action: "wait", target: { selector: "[data-testid=menu]" } },
      { action: "scroll", target: { role: "heading", name: "Pricing" } },
    ];
    expect(checkSteps(steps)).toEqual({ steps });
  });

  it("drop what a step does not use, and keep a press aimed at a target", () => {
    expect(checkSteps([{ action: "click", target: { role: "button", name: "Go", extra: 1 }, text: "unused" }])).toEqual({ steps: [{ action: "click", target: { role: "button", name: "Go" } }] });
    expect(checkSteps([{ action: "press", key: "Escape", target: { text: "Menu" } }])).toEqual({ steps: [{ action: "press", key: "Escape", target: { text: "Menu" } }] });
  });

  it("refuse a target with no role, text or selector, and say which step", () => {
    expect(checkSteps([{ action: "click", target: { role: "button", name: "Go" } }, { action: "click", target: { name: "Go" } }])).toEqual({ error: `Step 2: ${NO_TARGET}` });
    expect(checkSteps([{ action: "hover" }])).toEqual({ error: `Step 1: ${NO_TARGET}` });
    expect(checkSteps([{ action: "click", target: { role: "  ", text: "" } }])).toEqual({ error: `Step 1: ${NO_TARGET}` });
  });

  it("refuse an unknown action, a type step with no text, a press with no key, and a list that is not one", () => {
    expect(checkSteps([{ action: "drag", target: { text: "x" } }])).toEqual({ error: "Step 1: the action is one of click, type, press, hover, wait, scroll." });
    expect(checkSteps([{ action: "type", target: { text: "x" } }])).toEqual({ error: "Step 1: a type step needs the text to type." });
    expect(checkSteps([{ action: "press", key: "" }])).toEqual({ error: "Step 1: a press step needs a key, such as Enter or Escape." });
    expect(checkSteps("click")).toEqual({ error: "Steps are a list." });
    expect(checkSteps(undefined)).toEqual({ steps: [] });
    expect("error" in checkSteps(Array.from({ length: SCREEN_STEPS_MAX + 1 }, () => ({ action: "press", key: "Tab" })))).toBe(true);
  });

  it("read as what a person does", () => {
    expect(describeStep({ action: "click", target: { role: "button", name: "Generate" } })).toBe("click button Generate");
    expect(describeStep({ action: "type", target: { role: "textbox", name: "Prompt" }, text: "fox" })).toBe('type "fox" into textbox Prompt');
    expect(describeStep({ action: "press", key: "Enter" })).toBe("press Enter");
    expect(describeStep({ action: "hover", target: { text: "Settings" } })).toBe('hover "Settings"');
    expect(describeStep({ action: "wait", target: { selector: "#menu" } })).toBe("wait for #menu");
    expect(describeStep({ action: "scroll", target: { role: "dialog" } })).toBe("scroll to dialog");
  });
});

describe("a Screen's saved state", () => {
  it("is refused whole when its stored steps or mocks fail the checks, never shown with the bad list dropped", () => {
    const steps = [{ action: "click", target: { role: "button", name: "Menu" } }];
    const mocks = [{ url: "/api/items", fail: true }];
    expect(checkSavedState({ steps, mocks })).toEqual({ state: { steps, mocks: [{ url: "/api/items", fail: true }] } });
    expect(checkSavedState({})).toEqual({ state: undefined });
    expect(checkSavedState({ steps: [{ action: "teleport" }], mocks })).toEqual({ error: expect.stringMatching(/^This Screen's saved state does not hold up, so it is not shown: Step 1: the action is one of /) });
    expect(checkSavedState({ steps, mocks: "everything" })).toEqual({ error: "This Screen's saved state does not hold up, so it is not shown: Mocks are a list." });
  });

  it("holds a seed on its own, and is refused whole when the seed fails the checks", () => {
    const seed = { local: { theme: "dark" }, cookies: { session: "signed-in" } };
    expect(checkSavedState({ seed })).toEqual({ state: { steps: [], mocks: [], seed } });
    expect(checkSavedState({ seed: { cookies: { "bad name": "x" } } })).toEqual({ error: expect.stringMatching(/^This Screen's saved state does not hold up, so it is not shown: The cookie "bad name" /) });
  });
});

describe("a Screen state's seed", () => {
  it("takes the localStorage keys and the cookies to set before the page loads, and drops an empty one", () => {
    expect(checkSeed({ local: { theme: "dark", "user:1": '{"name":"Ada"}' }, cookies: { session: "abc.123", consent: "" } })).toEqual({ seed: { local: { theme: "dark", "user:1": '{"name":"Ada"}' }, cookies: { session: "abc.123", consent: "" } } });
    expect(checkSeed({ local: { theme: "dark" } })).toEqual({ seed: { local: { theme: "dark" } } });
    expect(checkSeed({ local: {}, cookies: {} })).toEqual({ seed: undefined });
    expect(checkSeed(undefined)).toEqual({ seed: undefined });
  });

  it("refuses a cookie a browser would not take, a value that is not text, too many entries, and anything but the two lists", () => {
    expect(checkSeed({ cookies: { "a;b": "x" } })).toEqual({ error: expect.stringMatching(/^The cookie "a;b" /) });
    expect(checkSeed({ cookies: { session: "a; Path=/admin" } })).toEqual({ error: expect.stringMatching(/^The cookie "session" /) });
    expect(checkSeed({ local: { theme: 1 } })).toEqual({ error: 'The localStorage key "theme" takes text.' });
    expect(checkSeed({ local: { "": "x" } })).toEqual({ error: "A localStorage key is a name." });
    expect("error" in checkSeed({ cookies: Object.fromEntries(Array.from({ length: SCREEN_SEED_MAX + 1 }, (_, at) => [`c${at}`, "x"])) })).toBe(true);
    expect(checkSeed("theme=dark")).toEqual({ error: 'The seed is {"local"?: {"key": "value"}, "cookies"?: {"name": "value"}}.' });
    expect(checkSeed({ session: { a: "b" } })).toEqual({ error: 'The seed is {"local"?: {"key": "value"}, "cookies"?: {"name": "value"}}.' });
  });
});

describe("a failed step's reason", () => {
  it("is cut to a few lines and kept on one line, since the page under test writes it", () => {
    const steps = [{ action: "click" as const, target: { role: "button", name: "Menu" } }];
    expect(stepFailure(steps, 0, "nothing  matched\n\nhere")).toBe("Step 1, click button Menu, failed: nothing matched here");
    const long = stepFailure(steps, 0, "y".repeat(5000));
    expect(long.length).toBe("Step 1, click button Menu, failed: ".length + STEP_REASON_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("a Screen's mocks", () => {
  it("default to a 200 answer, uppercase the method, and turn a JSON body into text with its content type", () => {
    expect(checkMocks([{ method: "get", url: "/api/items", body: [] }])).toEqual({
      mocks: [{ method: "GET", url: "/api/items", status: 200, headers: { "content-type": "application/json" }, body: "[]", delay: 0 }],
    });
    expect(checkMocks([{ url: "/api/*", fail: true }])).toEqual({ mocks: [{ url: "/api/*", fail: true }] });
    expect(checkMocks([{ url: "/slow", status: 503, headers: { "retry-after": "1" }, body: "busy", delay: 1500 }])).toEqual({
      mocks: [{ url: "/slow", status: 503, headers: { "retry-after": "1" }, body: "busy", delay: 1500 }],
    });
  });

  it("refuse a mock with no URL pattern, a bad status, a bad delay or a bad method", () => {
    expect(checkMocks([{ body: "x" }])).toEqual({ error: "Mock 1: name the request's URL pattern, such as /api/items or https://api.example.com/*." });
    expect(checkMocks([{ url: "/a", status: 42 }])).toEqual({ error: "Mock 1: the status is a number from 200 to 599." });
    expect(checkMocks([{ url: "/a", delay: -1 }])).toEqual({ error: "Mock 1: the delay is a number of milliseconds from 0 to 60000." });
    expect(checkMocks([{ url: "/a", method: "FETCH THIS" }])).toEqual({ error: "Mock 1: the method is an HTTP method such as GET or POST." });
  });

  it("match a request by method and URL pattern, the first match winning", () => {
    const mocks = [
      { method: "POST", url: "/api/items", status: 201 },
      { url: "/api/items", body: "[]" },
      { url: "/api/items/*", status: 404 },
      { url: "https://api.example.com/v1/*", fail: true },
    ];
    expect(matchMock(mocks, { method: "post", url: "http://127.0.0.1:4100/api/items" })).toBe(mocks[0]);
    expect(matchMock(mocks, { method: "GET", url: "http://127.0.0.1:4100/api/items?page=2" })).toBe(mocks[1]);
    expect(matchMock(mocks, { method: "GET", url: "http://127.0.0.1:4100/api/items/7" })).toBe(mocks[2]);
    expect(matchMock(mocks, { method: "GET", url: "https://api.example.com/v1/users" })).toBe(mocks[3]);
    expect(matchMock(mocks, { method: "GET", url: "https://api.example.com/v2/users" })).toBeUndefined();
    expect(matchMock(mocks, { method: "GET", url: "http://127.0.0.1:4100/api/itemsx" })).toBeUndefined();
    expect(matchMock([{ url: "/search?q=*" }], { method: "GET", url: "http://127.0.0.1:4100/search?q=fox" })).toBeDefined();
    expect(matchMock([{ url: "/search?q=*" }], { method: "GET", url: "http://127.0.0.1:4100/search" })).toBeUndefined();
  });
});

describe("a Screen's label", () => {
  it("reads as its branch and its state, or its route when it holds no state", () => {
    expect(screenLabel({ branch: "feature/pricing", route: "/pricing", state: "the plan picker open" })).toBe("feature/pricing · the plan picker open");
    expect(screenLabel({ branch: "feature/pricing", route: "/pricing", state: "  " })).toBe("feature/pricing · /pricing");
    expect(screenLabel({ branch: "trunk", route: "/" })).toBe("trunk · /");
    expect(screenLabel({ branch: "", route: "/settings" })).toBe("/settings");
    expect(screenLabel({ branch: "trunk", route: "/", warnings: 2 })).toBe("trunk · / · ⚠ 2");
    expect(screenLabel({ branch: "trunk", route: "/", warnings: 0 })).toBe("trunk · /");
  });

  it("splits into the branch, which gives way first, and what tells two Screens on one branch apart", () => {
    expect(screenLabelParts({ branch: "feature/pricing", route: "/pricing", state: "the plan picker open" })).toEqual({ text: "feature/pricing", detail: "· the plan picker open" });
    expect(screenLabelParts({ branch: "trunk", route: "/", warnings: 2 })).toEqual({ text: "trunk", detail: "· / · ⚠ 2" });
    expect(screenLabelParts({ branch: "", route: "/settings" })).toEqual({ text: "/settings" });
  });
});

describe("the branch chip", () => {
  it("names the branch, and counts changed files only when there are some", () => {
    expect(branchChip({ branch: "feature/pricing", changes: 0 })).toEqual({ name: "feature/pricing", count: undefined, label: "Branch feature/pricing", changes: "Changes" });
    expect(branchChip({ branch: "feature/pricing", changes: 1 })).toEqual({ name: "feature/pricing", count: "1", label: "Branch feature/pricing, 1 changed file", changes: "Changes (1)" });
    expect(branchChip({ branch: "trunk", changes: 12 })).toEqual({ name: "trunk", count: "12", label: "Branch trunk, 12 changed files", changes: "Changes (12)" });
    expect(branchChip({ branch: "chore/codemod", changes: 1284 })).toEqual({ name: "chore/codemod", count: "1,284", label: "Branch chore/codemod, 1,284 changed files", changes: "Changes (1,284)" });
  });
});

describe("a person navigating inside a Screen", () => {
  const props = { w: 1280, h: 800, instance: "abc", route: "/app", title: "trunk", dials: { accent: "#f00" }, state: "the menu open", steps: [{ action: "press", key: "Escape" }], mocks: [{ url: "/api/items" }], seed: { local: { theme: "dark" } } };

  it("moves the Screen to the new route as a plain page, keeping its size and Parameters", () => {
    expect(followNavigation(props, "/app/about")).toEqual({ w: 1280, h: 800, instance: "abc", route: "/app/about", title: "trunk", dials: { accent: "#f00" } });
  });

  it("changes nothing when the route is the one the Screen shows, or is not a route", () => {
    expect(followNavigation(props, "/app")).toBeUndefined();
    expect(followNavigation(props, "https://example.com/")).toBeUndefined();
  });
});

describe("a state token in a Screen's route", () => {
  const ROUTES = ["/search?q=a%20b", "/?preview", "/p?x=a~b&y=%2F&z=1+2", "/settings", "/app#tab"];

  it("leaves the rest of the route byte for byte when the proxy takes it out", () => {
    for (const route of ROUTES) {
      const hash = route.indexOf("#");
      const sent = stateRoute(route, "abc");
      expect(takeStateParam(hash === -1 ? sent : sent.slice(0, sent.indexOf("#")))).toEqual({ path: hash === -1 ? route : route.slice(0, hash), token: "abc" });
    }
    expect(takeStateParam("/search?q=a%20b")).toEqual({ path: "/search?q=a%20b", token: undefined });
  });

  it("leaves the rest of the page's address byte for byte when the bridge takes it out", () => {
    for (const route of ROUTES) {
      const sent = new URL(stateRoute(route, "abc"), "http://127.0.0.1:4101");
      const replaced: string[] = [];
      const win: any = {
        parent: undefined,
        location: { href: sent.href, pathname: sent.pathname, search: sent.search, hash: sent.hash },
        history: { state: null, replaceState: (_state: unknown, _title: string, to: string) => replaced.push(to), pushState: () => undefined },
        document: { readyState: "loading", referrer: "", head: { appendChild: () => undefined }, createElement: () => ({ src: "" }), addEventListener: () => undefined, querySelector: () => null },
        console: { error: () => undefined },
        URL,
        addEventListener: () => undefined,
        requestAnimationFrame: () => undefined,
      };
      win.parent = win;
      new Function("window", screenBridgeSource())(win);
      expect(replaced).toEqual([route]);
    }
  });
});

describe("a Screen's own parameters in a redirect", () => {
  const from = "http://127.0.0.1:4101/";
  const RESTORE = `__unframed_restore=s_${"a".repeat(32)}`;
  const asked = `/old?tab=1&__unframed_state=t0k&${RESTORE}&__unframed_switch=items%3Aempty#top`;

  it("follows the dev server to another page of the app, relative or absolute, replacing any already there", () => {
    expect(carryUnframedParams("/en", from, "/old?__unframed_state=t0k")).toBe("/en?__unframed_state=t0k");
    expect(carryUnframedParams("en?x=1#top", `${from}docs/`, "/old?__unframed_state=t0k")).toBe("en?x=1&__unframed_state=t0k#top");
    expect(carryUnframedParams("http://127.0.0.1:4101/login?next=%2F", from, "/old?__unframed_state=t0k")).toBe("http://127.0.0.1:4101/login?next=%2F&__unframed_state=t0k");
    expect(carryUnframedParams("/en?__unframed_state=old", from, "/old?__unframed_state=t0k")).toBe("/en?__unframed_state=t0k");
  });

  it("carries a frozen state's restore id and the mock switch beside the token, and alone", () => {
    expect(carryUnframedParams("/en?x=1", from, asked)).toBe(`/en?x=1&__unframed_state=t0k&${RESTORE}&__unframed_switch=items%3Aempty`);
    expect(carryUnframedParams("/en", from, `/old?${RESTORE}`)).toBe(`/en?${RESTORE}`);
    expect(carryUnframedParams(`/en?__unframed_restore=s_${"b".repeat(32)}`, from, `/old?${RESTORE}`)).toBe(`/en?${RESTORE}`);
    expect(carryUnframedParams("/en", from, "/old?tab=1")).toBe("/en");
  });

  it("stays behind when the redirect leaves the app", () => {
    expect(carryUnframedParams("https://accounts.example.com/sign-in", from, asked)).toBe("https://accounts.example.com/sign-in");
    expect(carryUnframedParams("//cdn.example.com/x", from, asked)).toBe("//cdn.example.com/x");
    expect(carryUnframedParams("http://127.0.0.1:4102/", from, asked)).toBe("http://127.0.0.1:4102/");
    expect(carryUnframedParams("http://[bad", from, asked)).toBe("http://[bad");
  });
});

describe("a recording of steps by hand", () => {
  const click = (name: string): ScreenStep => ({ action: "click", target: { role: "button", name } });
  const recordMany = (existing: number, count: number) => Array.from({ length: count }, (_, at) => click(`Step ${at}`)).reduce(recordStep, listening(newRecording(existing)));

  it("says it is starting until the Screen's page listens, then counts from the Screen's own steps", () => {
    expect(recordingLabel(newRecording(4))).toBe(RECORDING_STARTING);
    expect(recordingLabel(listening(newRecording(4)))).toBe(`4 of ${SCREEN_STEPS_MAX} steps`);
  });

  it("counts the Screen's own steps and the recorded ones against the limit a state takes", () => {
    expect(recordingLabel(listening(newRecording(0)))).toBe(`0 of ${SCREEN_STEPS_MAX} steps`);
    expect(recordingLabel(recordMany(0, 1))).toBe(`1 of ${SCREEN_STEPS_MAX} steps`);
    expect(recordingLabel(recordMany(4, 3))).toBe(`7 of ${SCREEN_STEPS_MAX} steps`);
  });

  it("stops keeping steps once the state is full, and says the later ones were not kept", () => {
    const short = recordMany(0, 3);
    expect(short.steps).toHaveLength(3);
    expect(short.dropped).toBe(false);
    const full = recordMany(0, SCREEN_STEPS_MAX + 2);
    expect(full.steps).toHaveLength(SCREEN_STEPS_MAX);
    expect(full.steps.at(-1)).toEqual(click(`Step ${SCREEN_STEPS_MAX - 1}`));
    expect(full.dropped).toBe(true);
    expect(recordingLabel(full)).toBe(`${SCREEN_STEPS_MAX} of ${SCREEN_STEPS_MAX} steps`);
    const carried = recordMany(SCREEN_STEPS_MAX - 2, 5);
    expect(carried.steps).toHaveLength(2);
    expect(carried.dropped).toBe(true);
    expect(recordingLabel(carried)).toBe(`${SCREEN_STEPS_MAX} of ${SCREEN_STEPS_MAX} steps`);
    const already = recordStep(listening(newRecording(SCREEN_STEPS_MAX)), click("Menu"));
    expect(already.steps).toEqual([]);
    expect(already.dropped).toBe(true);
    expect(RECORDING_FULL).toContain(`${SCREEN_STEPS_MAX} steps`);
  });
});
