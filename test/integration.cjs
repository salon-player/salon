const { chromium } = require("playwright-core"),
  http = require("node:http"),
  fs = require("node:fs"),
  dgram = require("node:dgram"),
  assert = require("node:assert/strict"),
  { spawn } = require("node:child_process"),
  events = require("node:events"),
  net = require("node:net");
const path = require("node:path");
const dist = path.resolve(__dirname, "../dist/linux");
const ip = "192.168.207.9",
  actions = [],
  audio = [],
  servers = [];
let child, browser, udp, panel;
const listen = async (port, host, handler) => {
  const srv = http.createServer(handler);
  servers.push(srv);
  srv.listen(port, host);
  await events.once(srv, "listening");
  return srv;
};
(async () => {
  let media;
  await listen(80, ip, (q, r) => {
    assert.equal(q.url, "/YamahaExtendedControl/v1/main/setPower?power=on");
    actions.push("wake");
    r.end('{"response_code":0}');
  });
  await listen(8010, ip, async (q, r) => {
    if (q.method === "GET") {
      r.end(
        "<root><device><manufacturer>Yamaha Corporation</manufacturer><friendlyName>RX-V481 test</friendlyName><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service></serviceList></device></root>",
      );
      return;
    }
    const chunks = [];
    for await (const chunk of q) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const act = q.headers.soapaction.split("#")[1].replace('"', "");
    actions.push(act);
    if (act === "SetAVTransportURI")
      media = body.match(/<CurrentURI>(.*?)<\/CurrentURI>/)[1];
    r.end("<ok/>");
    if (act === "Play") {
      const dest = [];
      audio.push(dest);
      http
        .get(media, (res) => {
          res.on("data", (b) => dest.push(b));
          res.on("error", () => {});
        })
        .on("error", () => {});
    }
  });
  // A radio directory with one station, and the station itself: an old
  // SHOUTcast-style server ("ICY 200 OK") that sends the title of the piece.
  const radioAsked = [];
  await listen(8020, ip, (q, r) => {
    radioAsked.push(q.url);
    r.setHeader("Content-Type", "application/json");
    r.end(
      JSON.stringify([
        { stationuuid: "test-1", name: "Salon Test FM", url: "http://" + ip + ":8021/live", url_resolved: "http://" + ip + ":8021/live", codec: "MP3", bitrate: 128, hls: 0, lastcheckok: 1, countrycode: "PL", tags: "jazz,test", clickcount: 10, favicon: "" },
        { stationuuid: "test-2", name: "Broken HLS", url_resolved: "http://" + ip + ":8021/hls", codec: "AAC", hls: 1, lastcheckok: 1, clickcount: 99 },
      ]),
    );
  });
  const tone = fs.readFileSync("radio.mp3");
  const station = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      const every = 16000;
      socket.write("ICY 200 OK\r\ncontent-type: audio/mpeg\r\nicy-name: Salon Test FM\r\nicy-metaint: " + every + "\r\n\r\n");
      const meta = Buffer.from("StreamTitle='Test Artist - Test Song';");
      const block = Buffer.alloc(1 + Math.ceil(meta.length / 16) * 16);
      block[0] = Math.ceil(meta.length / 16);
      meta.copy(block, 1);
      let at = 0;
      const send = () => {
        if (socket.destroyed) return clearInterval(timer);
        let part = tone.subarray(at, at + every);
        at += every;
        if (part.length < every) {
          at = every - part.length;
          part = Buffer.concat([part, tone.subarray(0, at)]);
        }
        socket.write(Buffer.concat([part, block]));
      };
      const timer = setInterval(send, 1000);
      send();
      socket.on("close", () => clearInterval(timer));
    });
  });
  servers.push(station);
  station.listen(8021, ip);
  await events.once(station, "listening");
  udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
  udp.bind(1900);
  await events.once(udp, "listening");
  udp.addMembership("239.255.255.250", ip);
  udp.on("message", (_m, from) =>
    udp.send(
      "HTTP/1.1 200 OK\r\nLOCATION: http://" + ip + ":8010/desc.xml\r\n\r\n",
      from.port,
      from.address,
    ),
  );
  child = spawn(path.join(dist, "Salon"), {
    env: {
      ...process.env,
      SALON_NO_BROWSER: "1",
      // The assertions below read the Polish interface.
      SALON_LANG: "pl",
      // Settings, state, history and cache all go to one folder, like a portable copy.
      SALON_HOME: process.cwd() + "/salon-home",
      // The radio directory and its station are on the test network.
      SALON_RADIO_API: "http://" + ip + ":8020",
    },
  });
  child.stderr.pipe(process.stderr);
  const [first] = await events.once(child.stdout, "data");
  const host = first.toString().match(/http:\/\/[^\s]+/)[0];
  const ext = path.join(dist, "bridge"),
    id = "khcljlbahemgmkhefeaeklcefgjhjojl";
  const context = await chromium.launchPersistentContext(
    process.cwd() + "/helium-test-profile",
    {
      executablePath: path.join(dist, "engine/helium"),
      ignoreDefaultArgs: [
        "--disable-extensions",
        "--disable-component-extensions-with-background-pages",
        "--disable-background-networking",
        "--disable-component-update",
      ],
      headless: false,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--app=" + host,
        "--load-extension=" + ext,
        "--allowlisted-extension-id=" + id,
        "--no-first-run",
        "--autoplay-policy=no-user-gesture-required",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    },
  );
  browser = context;
  context.on("serviceworker", (worker) => console.log("worker", worker.url()));
  // Video A plays a steady tone and never ends; video B is a one-second file that ends.
  await context.route("https://www.youtube.com/sample.mp3", (route) =>
    route.fulfill({ contentType: "audio/mpeg", body: fs.readFileSync("sample.mp3") }),
  );
  await context.route("https://www.youtube.com/watch*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: route.request().url().includes("BBBBBBBBBBB")
        ? '<title>Yamaha test B</title><video src="/sample.mp3" autoplay></video>'
        : "<title>Yamaha test</title><script>const a=new AudioContext(), o=a.createOscillator();o.connect(a.destination);o.start()</script><p>Utwór testowy</p>",
    }),
  );
  const page =
    context.pages().find((p) => p.url().includes("127.0.0.1")) ||
    (await context.newPage());
  panel = page;
  page.on("pageerror", (e) => console.error(e));
  page.on("console", (m) => console.log("UI", m.type(), m.text()));
  // The --app window already shows the panel; navigating to the same address
  // again never commits in this engine, so only open it when it is missing.
  if (!page.url().startsWith(host))
    await page.goto(host, { waitUntil: "domcontentloaded", timeout: 10000 });
  await page.waitForLoadState("domcontentloaded", { timeout: 10000 });
  const statusIs = (text, timeout = 10000) =>
    page.waitForFunction(
      (t) => document.querySelector("#status").textContent.includes(t),
      text,
      { timeout },
    );
  await page.waitForFunction(
    () => document.querySelector("#devices").value.includes("192.168."),
    {},
    { timeout: 10000 },
  );
  console.log("Receiver discovered or restored");

  // A finite MP3 file reaches the receiver byte for byte.
  await page.locator("#mp3").setInputFiles("sample.mp3");
  await statusIs("pobrała", 8000);
  assert.deepEqual(Buffer.concat(audio[0]), fs.readFileSync("sample.mp3"));
  await page.locator("#stop").click();
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Zatrzymano",
  );
  console.log("Finite MP3 matched byte-for-byte");

  // A pasted link is found and played in the hidden player window.
  const find = async (link) => {
    await page.locator("#q").fill(link);
    await page.locator("#q").press("Enter");
    await page.locator(".result").first().waitFor({ timeout: 15000 });
  };
  await find("https://www.youtube.com/watch?v=AAAAAAAAAAA");
  const player = context.waitForEvent("page", { timeout: 12000 });
  await page.locator('.result [data-act="now"]').first().click();
  const playerPage = await player;
  await playerPage.waitForURL("https://www.youtube.com/watch?v=AAAAAAAAAAA", { timeout: 12000 });
  await statusIs("odbiera dźwięk", 12000);
  await page.waitForTimeout(4200);
  fs.writeFileSync("embedded-received.mp3", Buffer.concat(audio[1]));
  console.log("Captured bytes", fs.statSync("embedded-received.mp3").size);
  assert(fs.statSync("embedded-received.mp3").size > 20000);

  // The queue advances by itself and the session ends with the queue.
  await find("https://youtu.be/BBBBBBBBBBB");
  await page.locator('.result [data-act="end"]').first().click();
  await page.locator("#queue .row").first().waitFor();
  assert.equal(await page.locator("#queue .row").count(), 1);
  // Next from the system media controls: the page's media session belongs to Salon.
  assert(await playerPage.evaluate(() => Object.hasOwn(navigator.mediaSession, "setActionHandler")));
  // With the panel in the background, the next piece is announced by a notification.
  await page.evaluate(() => (document.hasFocus = () => false));
  await playerPage.evaluate(() => window.postMessage({ salon: "media", action: "nexttrack" }, location.origin));
  await playerPage.waitForURL("https://www.youtube.com/watch?v=BBBBBBBBBBB", { timeout: 8000 });
  const worker =
    context.serviceWorkers().find((w) => w.url().includes(id)) ||
    (await context.waitForEvent("serviceworker", { predicate: (w) => w.url().includes(id) }));
  let shown = {};
  for (let i = 0; i < 20 && !shown["salon-now"]; i++) {
    shown = await worker.evaluate(() => chrome.notifications.getAll());
    await page.waitForTimeout(200);
  }
  assert(shown["salon-now"], "the new piece was not announced");
  await page.evaluate(() => delete document.hasFocus);
  console.log("System next and notification work");
  await statusIs("Kolejka zakończona", 12000);
  await page.waitForFunction(() => document.querySelectorAll("#history .row").length === 2);
  console.log("Queue advanced and finished");

  // Laptop speakers: the player window opens without the receiver and closes on stop.
  await page.locator("#devices").selectOption("local");
  await page.locator("#historyBox summary").click();
  // History lists the newest first: B, then A. A plays a steady tone and does not end by itself.
  await page.locator("#history .actions button").nth(1).click();
  // Listen before clicking, so a quick window is not missed.
  const opened = context.waitForEvent("page", { timeout: 12000 });
  await page.locator("#playpause").click();
  const localPlayer = await opened;
  await localPlayer.waitForURL("https://www.youtube.com/watch?v=AAAAAAAAAAA", { timeout: 8000 });
  await statusIs("Na głośnikach laptopa");
  // Previous goes back to B, played last, and puts A back at the top of the queue.
  await page.locator("#prev").click();
  await localPlayer.waitForURL("https://www.youtube.com/watch?v=BBBBBBBBBBB", { timeout: 8000 });
  // B is short; when it ends, A comes back from the queue.
  await localPlayer.waitForURL("https://www.youtube.com/watch?v=AAAAAAAAAAA", { timeout: 12000 });
  console.log("Previous works");
  const closed = localPlayer.isClosed()
    ? Promise.resolve()
    : localPlayer.waitForEvent("close", { timeout: 8000 });
  await page.locator("#stop").click();
  await closed;
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Zatrzymano",
  );
  console.log("Local playback started and stopped");

  // Settings, state and history are written to disk and come back after a reload.
  const home = path.join(process.cwd(), "salon-home");
  const readJSON = (name) => JSON.parse(fs.readFileSync(path.join(home, name), "utf8"));
  const plays = async () => {
    for (let i = 0; i < 40; i++) {
      try {
        const list = readJSON("history.json");
        const a = list.find((e) => e.id === "AAAAAAAAAAA");
        const saved = readJSON("state.json");
        if (a?.plays === 2 && saved.now === null && saved.output === "local") return list;
      } catch {}
      await page.waitForTimeout(250);
    }
    throw Error("history.json and state.json were not written");
  };
  const list = await plays();
  assert.deepEqual(list.map((e) => e.id), ["AAAAAAAAAAA", "BBBBBBBBBBB"]);
  assert(list.every((e) => e.played > 0));
  assert.equal(readJSON("settings.json").receiver.ip, ip);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll("#history .row").length === 2);
  assert.equal(await page.locator("#devices").inputValue(), "local");
  // The settings dialog shows the data folders.
  await page.locator("#openPrefs").click();
  assert.equal(await page.locator("#path-state").textContent(), home);
  await page.locator("#prefs [value=close]").click();
  console.log("Settings, state and history kept");
  // Internet radio on the laptop speakers: the panel plays the station itself.
  await page.locator('.filters [data-filter="radio"]').click();
  await page.locator(".station").first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator(".station").count(), 1, "HLS stations are left out");
  assert(radioAsked.some((u) => u.includes("hidebroken=true")));
  assert.equal(await page.locator("#q").getAttribute("placeholder"), "Nazwa stacji, miasto albo gatunek");
  await page.locator('.station [data-act="listen"]').click();
  await statusIs("♪ Test Artist - Test Song", 12000);
  assert.equal(await page.locator("#nowTitle").textContent(), "Salon Test FM");
  assert.equal(await page.locator("#remaining").textContent(), "na żywo");
  await page.locator(".station.playing").first().waitFor({ timeout: 5000 });
  await page.locator('.station [data-act="favourite"]').first().click();
  // A pause lets go of the stream; play connects again.
  await page.locator("#playpause").click();
  await page.waitForFunction(() => document.querySelector("#elapsed").textContent === "—");
  await page.evaluate(() => (document.querySelector("#status").textContent = ""));
  await page.locator("#playpause").click();
  await statusIs("♪ Test Artist - Test Song", 12000);
  await page.locator("#stop").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Zatrzymano");
  console.log("Radio played on the laptop speakers");

  // On the receiver the player window plays the station and the receiver gets MP3.
  await page.locator("#devices").selectOption({ index: 1 });
  const radioWindow = context.waitForEvent("page", { timeout: 12000 });
  await page.locator('.station [data-act="listen"]').first().click();
  const radioPlayer = await radioWindow;
  await radioPlayer.waitForURL(/\/radio\.html\?/, { timeout: 12000 });
  await statusIs("♪ Test Artist - Test Song", 20000);
  const heard = audio.length - 1;
  await page.waitForTimeout(4200);
  fs.writeFileSync("radio-received.mp3", Buffer.concat(audio[heard]));
  console.log("Radio bytes", fs.statSync("radio-received.mp3").size);
  assert(fs.statSync("radio-received.mp3").size > 20000);
  // Next goes back to the queue: a YouTube piece takes over the same player
  // window and the receiver's stream, without waking the receiver again.
  await page.locator("#historyBox summary").click();
  await page.locator("#history .actions button").first().click();
  await page.locator("#queue .row").first().waitFor();
  await page.locator("#skip").click();
  await radioPlayer.waitForURL(/youtube\.com\/watch/, { timeout: 8000 });
  const ended = radioPlayer.waitForEvent("close", { timeout: 8000 });
  await page.locator("#stop").click();
  await ended;
  const saved = readJSON("state.json");
  assert.deepEqual(saved.stations.map((s) => s.id), ["test-1"]);
  assert.equal(saved.heard[0].id, "test-1");
  console.log("Radio played on the receiver and handed over to YouTube");

  const info = await context.newPage();
  await info.goto("chrome://extensions-internals");
  const internals = await info.locator("body").innerText();
  fs.writeFileSync("extension-state.json", internals);
  console.log("uBO present:", /uBlock Origin/i.test(internals));
  const ubo = JSON.parse(internals).find((e) => e.name === "uBlock Origin");
  assert.equal(ubo.location, "COMPONENT");
  assert.equal(ubo.disable_reasons.length, 0);
  assert.deepEqual(actions, [
    "wake",
    "SetAVTransportURI",
    "Play",
    "Stop",
    "wake",
    "SetAVTransportURI",
    "Play",
    "Stop",
    "wake",
    "SetAVTransportURI",
    "Play",
    "Stop",
  ]);
  console.log("PASS", actions);
})()
  .catch(async (e) => {
    console.error(e);
    process.exitCode = 1;
    if (panel)
      console.error(
        "Panel status:",
        await panel.locator("#status").textContent().catch(String),
        "| pages:",
        browser?.pages().map((p) => p.url()),
      );
  })
  .finally(async () => {
    if (browser) await browser.close();
    if (child) child.kill("SIGINT");
    if (udp) udp.close();
    for (const s of servers) {
      s.closeAllConnections?.();
      s.close();
    }
  });
