// `--simulate`: drives the waitlist scenario through the real bridge pipeline
// with provider "simulated". It exercises the Live transport without a coding
// agent; it is NOT evidence of Claude Code or Codex behaviour.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runSimulation(city, log) {
  log("simulation: starting waitlist scenario (provider=simulated)");
  city.reset({
    provider: "simulated",
    sessionId: "sim-" + Date.now(),
    task: "Add a waitlist for sold-out events",
    buildings: [
      { id: "web", name: "Web", files: ["EventPage.tsx", "JoinWaitlistButton.tsx", "api-client.ts"] },
      { id: "api", name: "API", files: ["waitlist.service.ts", "bookings.service.ts", "routes.ts"] },
      { id: "tests", name: "Tests", files: ["waitlist.test.ts", "bookings.test.ts"] },
    ],
  });
  city.spawn("parent", "parent", "Parent");
  await wait(1500);
  city.spawn("w-web", "worker", "Web worker");
  city.spawn("w-api", "worker", "API worker");
  city.spawn("w-tests", "worker", "Tests worker");
  city.activity("w-web", { building: "web", action: "edit", file: "web/JoinWaitlistButton.tsx" });
  city.activity("w-api", { building: "api", action: "edit", file: "api/waitlist.service.ts" });
  city.activity("w-tests", { building: "tests", action: "edit", file: "tests/waitlist.test.ts" });
  await wait(6000);
  const answer = await city.request(
    "sim-request-1",
    "w-api",
    "When a spot opens, should I book the next person automatically or ask them to confirm?",
    ["Ask them to confirm", "Book automatically"],
    "lens"
  );
  if (answer == null) return log("simulation: request cleared without a lens answer");
  await wait(600);
  city.ack("sim-request-1", answer);
  await wait(2500);
  city.resume("sim-request-1");
  city.activity("w-api", { building: "api", action: "edit", file: "api/waitlist.service.ts" });
  log("simulation: finished");
}

module.exports = { runSimulation };
