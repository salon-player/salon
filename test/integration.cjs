const { chromium } = require("playwright-core"),
  http = require("node:http"),
  fs = require("node:fs"),
  dgram = require("node:dgram"),
  assert = require("node:assert/strict"),
  { spawn } = require("node:child_process"),
  events = require("node:events");
const path = require("node:path");
const dist = path.resolve(__dirname, "../dist/linux");
const ip = "192.168.207.9",
  actions = [],
  audio = [],
  servers = [];
let child, browser, udp;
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
  child = spawn(path.join(dist, "Yamaha-Player"), {
    env: {
      ...process.env,
      YAMAHA_NO_BROWSER: "1",
      XDG_CONFIG_HOME: process.cwd() + "/test-config",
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
  await context.route("https://www.youtube.com/watch*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Yamaha test</title><script>const a=new AudioContext(), o=a.createOscillator();o.connect(a.destination);o.start()</script><p>Utwór testowy</p>",
    }),
  );
  const page =
    context.pages().find((p) => p.url().includes("127.0.0.1")) ||
    (await context.newPage());
  page.on("pageerror", (e) => console.error(e));
  page.on("console", (m) => console.log("UI", m.type(), m.text()));
  console.log(
    "pages",
    context.pages().map((p) => p.url()),
  );
  await page.goto(host, { waitUntil: "domcontentloaded", timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelector("#devices").value.includes("192.168."),
    {},
    { timeout: 10000 },
  );
  console.log("Receiver discovered or restored");
  await page.locator("summary").click();
  await page.locator("#mp3").setInputFiles("sample.mp3");
  await page.locator("#playFile").click();
  await page.waitForFunction(
    () => document.querySelector("#status").textContent.includes("pobrała"),
    {},
    { timeout: 8000 },
  );
  assert.deepEqual(Buffer.concat(audio[0]), fs.readFileSync("sample.mp3"));
  await page.locator("#stop").click();
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Zatrzymano",
  );
  console.log("Finite MP3 matched byte-for-byte");
  await page
    .locator("#url")
    .fill("https://www.youtube.com/watch?v=00000000000");
  await page.locator("#capture").click();
  try {
    await page.waitForURL("https://www.youtube.com/watch*", { timeout: 12000 });
  } catch (e) {
    console.log("Panel:", await page.locator("#status").textContent());
    console.log(
      "Workers:",
      context.serviceWorkers().map((w) => w.url()),
    );
    throw e;
  }
  await page.waitForTimeout(4200);
  await page.mouse.click(95, (await page.evaluate(() => innerHeight)) - 37);
  await page.waitForURL(host + "/**", { timeout: 8000 });
  fs.writeFileSync("embedded-received.mp3", Buffer.concat(audio[1]));
  console.log("Captured bytes", fs.statSync("embedded-received.mp3").size);
  assert(fs.statSync("embedded-received.mp3").size > 20000);
  await page.locator("#devices").selectOption("local");
  await page
    .locator("#url")
    .fill("https://www.youtube.com/watch?v=00000000000");
  await page.locator("#capture").click();
  await page.waitForURL("https://www.youtube.com/watch*", { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.mouse.click(80, (await page.evaluate(() => innerHeight)) - 38);
  await page.waitForURL(host + "/**", { timeout: 8000 });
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
  ]);
  console.log("PASS", actions);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    if (child) child.kill("SIGINT");
    if (udp) udp.close();
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
  });
