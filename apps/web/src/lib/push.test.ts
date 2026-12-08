import { describe, expect, it } from "vitest";
import { deviceName, iosBrowser, supportOf } from "./push";

const IPHONE_SAFARI = (os: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1`;
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("push support", () => {
  it("works wherever the browser has push", () => {
    expect(supportOf(true, ANDROID, 5, false)).toBe("yes");
    expect(supportOf(true, IPHONE_SAFARI("18_1"), 5, true)).toBe("yes");
  });

  it("asks iPhone and iPad in a tab to go onto the Home Screen first", () => {
    expect(supportOf(false, IPHONE_SAFARI("18_1"), 5, false)).toBe("install");
    expect(supportOf(false, IPHONE_SAFARI("16_4"), 5, false)).toBe("install");
    expect(supportOf(false, IPHONE_CHROME, 5, false)).toBe("install");
    // An iPad says it is a Mac, but has touch.
    expect(supportOf(false, IPAD, 5, false)).toBe("install");
  });

  it("asks for a newer iOS before 16.4", () => {
    expect(supportOf(false, IPHONE_SAFARI("16_3"), 5, false)).toBe("update");
    expect(supportOf(false, IPHONE_SAFARI("15_8"), 5, true)).toBe("update");
  });

  it("has nothing to offer elsewhere", () => {
    // A Mac without touch, Android in a private window, or an installed app that still cannot push.
    expect(supportOf(false, IPAD, 0, false)).toBe("no");
    expect(supportOf(false, ANDROID, 5, false)).toBe("no");
    expect(supportOf(false, IPHONE_SAFARI("18_1"), 5, true)).toBe("no");
  });

  it("knows where Share is on iOS", () => {
    expect(iosBrowser(IPHONE_SAFARI("18_1"))).toBe("safari");
    expect(iosBrowser(IPHONE_CHROME)).toBe("other");
  });
});

describe("device names", () => {
  it("name the browser and the system", () => {
    const cases: [string, string][] = [
      ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome · Android"],
      ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge · Windows"],
      ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox · Windows"],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari · macOS"],
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari · iPhone"],
      ["Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "Samsung Internet · Android"],
      ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0", "Opera · Linux"],
      ["something else", "Browser"],
    ];
    for (const [agent, name] of cases) expect(deviceName(agent), agent).toBe(name);
  });
});
