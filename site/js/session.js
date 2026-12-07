/* Thinking Glasses web preview: the dummy coding agent.
 *
 * A scripted session modelled on the Lens's own Replay feed
 * (Assets/Scripts/ThinkingGlassesReplayFeed.ts): the waitlist task on a small
 * event-booking app. It emits events shaped like the bridge's protocol
 * (bridge/PROTOCOL.md), so the page reacts to them the way the Lens does.
 * Nothing here talks to a real agent. Time only moves inside update(dt).
 */
(function () {
  "use strict";
  var TG = (window.TG = window.TG || {});

  /* The repository the dummy agent works on. Line counts are made up but plausible. */
  TG.REPO = {
    name: "event-booking",
    task: "Add a waitlist for sold-out events",
    districts: [
      { id: "web", name: "Web", path: "web/src", lot: 0, blocks: [13, 14], files: [
        ["EventPage.tsx", 182], ["JoinWaitlistButton.tsx", 24], ["api-client.ts", 96], ["EventList.tsx", 140],
        ["BookingForm.tsx", 262], ["Header.tsx", 48], ["App.tsx", 64], ["styles.css", 214], ["main.tsx", 18],
        ["SoldOutBadge.tsx", 31], ["useEvents.ts", 77], ["format.ts", 39] ] },
      { id: "api", name: "API", path: "api/src", lot: 1, blocks: [15], files: [
        ["waitlist.service.ts", 40], ["waitlist.routes.ts", 58], ["bookings.service.ts", 310], ["events.routes.ts", 121],
        ["server.ts", 72], ["db.ts", 88], ["auth.middleware.ts", 66], ["email.ts", 54] ] },
      { id: "tests", name: "Tests", path: "tests", lot: 2, blocks: [16], files: [
        ["waitlist.spec.ts", 12], ["bookings.spec.ts", 230], ["events.spec.ts", 151], ["setup.ts", 30] ] },
      { id: "db", name: "db/migrations", path: "db/migrations", lot: 3, blocks: [9], files: [
        ["001_init.sql", 120], ["002_bookings.sql", 64], ["seed.sql", 45] ] },
      { id: "docs", name: "Docs", path: "docs", lot: 4, blocks: [19], files: [
        ["README.md", 140], ["api.md", 212], ["CONTRIBUTING.md", 61] ] },
    ],
    openLand: { 2: "park", 20: "playground", 10: "pitch", 0: "grove", 5: "bushes", 21: "grove" },
  };

  TG.QUESTION = {
    requestId: "replay-request-1",
    agentId: "worker-api",
    question: "When a spot opens, should I book the next person automatically or ask them to confirm?",
    options: ["Ask them to confirm", "Book automatically"],
  };

  var REQUEST_AT = 11;

  function DummySession(onEvent) {
    this.onEvent = onEvent;
    this.time = 0;
    this.steps = [];
    this.order = 0;
    this.seq = 0;
    this.started = false;
    this.paused = false;
    this.requestOpen = false;
    this.answered = false;
    this.answer = "";
    this.ended = false;
    this.run = 0;
  }

  DummySession.prototype.start = function () {
    this.run++;
    this.time = 0;
    this.steps = [];
    this.order = 0;
    this.seq = 0;
    this.started = true;
    this.requestOpen = false;
    this.answered = false;
    this.answer = "";
    this.ended = false;
    this.scheduleOpening();
  };

  DummySession.prototype.update = function (dt) {
    if (!this.started || this.paused) return;
    if (dt > 0 && dt < 1) this.time += dt;
    var due = [], later = [];
    for (var i = 0; i < this.steps.length; i++) (this.steps[i].t <= this.time ? due : later).push(this.steps[i]);
    if (!due.length) return;
    this.steps = later;
    due.sort(function (a, b) { return a.t - b.t || a.o - b.o; });
    var run = this.run;
    for (var j = 0; j < due.length; j++) {
      if (run !== this.run) return;
      due[j].fire();
    }
  };

  /** Jump forward to just before the question, for the "Go to the question" button. */
  DummySession.prototype.skipToQuestion = function () {
    if (this.time < REQUEST_AT - 1.2) this.time = REQUEST_AT - 1.2;
  };
  DummySession.prototype.secondsToQuestion = function () {
    return Math.max(0, REQUEST_AT - this.time);
  };

  /** The judge's answer. Returns false when there is nothing to answer. */
  DummySession.prototype.sendAnswer = function (requestId, text) {
    if (!this.requestOpen || this.answered || requestId !== TG.QUESTION.requestId) return false;
    this.answered = true;
    this.answer = text;
    var self = this;
    this.at(this.time + 0.6, function () {
      self.requestOpen = false;
      self.emit({ type: "input_ack", requestId: TG.QUESTION.requestId, answer: text });
      self.scheduleResume(self.time + 2.5);
    });
    return true;
  };

  DummySession.prototype.at = function (t, fire) {
    this.steps.push({ t: t, o: this.order++, fire: fire });
  };

  DummySession.prototype.emit = function (e) {
    e.seq = ++this.seq;
    if (this.onEvent) this.onEvent(e);
  };

  DummySession.prototype.spawn = function (id, role, label, task) {
    this.emit({ type: "agent_spawn", agentId: id, role: role, label: label, task: task });
  };

  DummySession.prototype.act = function (id, building, action, file, lines, detail) {
    var e = { type: "agent_activity", agentId: id, building: building, action: action };
    if (file) { e.file = file; e.path = pathOf(building, file); }
    if (lines) e.lines = lines;
    if (detail) e.detail = detail;
    this.emit(e);
  };

  DummySession.prototype.repoOp = function (op) {
    this.emit({ type: "repo_op", op: op, ok: true, remote: op === "commit" ? "" : "origin" });
  };

  DummySession.prototype.done = function (id, outcome) {
    this.emit({ type: "agent_done", agentId: id, outcome: outcome || "success" });
  };

  function pathOf(districtId, file) {
    for (var i = 0; i < TG.REPO.districts.length; i++) {
      var d = TG.REPO.districts[i];
      if (d.id === districtId) return d.path + "/" + file;
    }
    return file;
  }

  DummySession.prototype.scheduleOpening = function () {
    var s = this;
    this.at(0, function () {
      s.emit({
        type: "session_start", provider: "replay", sessionId: "web-sim-" + s.run, task: TG.REPO.task, repo: TG.REPO.name,
        districts: TG.REPO.districts.map(function (d) {
          return { id: d.id, name: d.name, path: d.path, lot: d.lot, files: d.files.map(function (f, i) {
            return { path: d.path + "/" + f[0], name: f[0], plot: i, lines: f[1] };
          }) };
        }),
      });
    });
    this.at(0.2, function () { s.repoOp("clone"); });
    this.at(0.5, function () {
      s.spawn("parent", "parent", "Parent agent", TG.REPO.task);
      s.act("parent", "square", "think", "", 0, "Planning the waitlist");
    });
    this.at(1.3, function () {
      s.spawn("worker-web", "worker", "Web worker", "Add a Join waitlist button to the event page");
      s.act("worker-web", "web", "read", "EventPage.tsx");
    });
    this.at(2.0, function () {
      s.spawn("worker-api", "worker", "API worker", "Store the waitlist and offer freed spots");
      s.act("worker-api", "api", "read", "bookings.service.ts");
    });
    this.at(2.7, function () {
      s.spawn("worker-tests", "worker", "Tests worker", "Write tests for the waitlist");
      s.act("worker-tests", "tests", "read", "bookings.spec.ts");
    });
    this.at(3.0, function () { s.act("parent", "square", "think", "", 0, "Coordinating three workers"); });
    this.at(3.6, function () { s.repoOp("pull"); });
    this.at(5.0, function () { s.act("worker-web", "web", "edit", "JoinWaitlistButton.tsx", 71); });
    this.at(5.8, function () { s.act("worker-api", "api", "edit", "waitlist.service.ts", 96); });
    this.at(6.6, function () { s.act("worker-tests", "tests", "edit", "waitlist.spec.ts", 58); });
    this.at(7.4, function () {
      s.emit({ type: "file_added", district: "db", file: { path: "db/migrations/003_waitlist.sql", name: "003_waitlist.sql", lines: 8 } });
      s.act("worker-api", "db", "edit", "003_waitlist.sql", 38);
    });
    this.at(9.0, function () { s.act("worker-tests", "tests", "run", "waitlist.spec.ts", 0, "Running tests"); });
    this.at(9.6, function () { s.act("worker-api", "api", "edit", "waitlist.service.ts", 118); });

    this.at(REQUEST_AT, function () {
      s.requestOpen = true;
      s.emit({
        type: "input_request", requestId: TG.QUESTION.requestId, agentId: TG.QUESTION.agentId,
        question: TG.QUESTION.question, options: TG.QUESTION.options.slice(), replyChannel: "lens", freeText: true,
      });
      s.act("parent", "square", "idle", "", 0, "Waiting for your answer");
    });
    // The question waits as long as it takes; the others carry on a little.
    this.at(REQUEST_AT + 3, function () { s.act("worker-web", "web", "edit", "api-client.ts", 112); });
    this.at(REQUEST_AT + 6, function () { s.act("worker-tests", "tests", "edit", "bookings.spec.ts", 246); });
    this.at(REQUEST_AT + 9, function () { s.act("worker-web", "web", "edit", "EventPage.tsx", 196); });
  };

  DummySession.prototype.scheduleResume = function (t) {
    var s = this;
    this.at(t, function () {
      s.emit({ type: "resume", requestId: TG.QUESTION.requestId, agentId: TG.QUESTION.agentId });
      s.act("parent", "square", "think", "", 0, "Reviewing the changes");
    });
    this.at(t + 0.3, function () { s.act("worker-api", "api", "edit", "waitlist.service.ts", 156); });
    this.at(t + 2.2, function () { s.act("worker-api", "api", "edit", "waitlist.routes.ts", 84); });
    this.at(t + 4, function () { s.act("worker-tests", "tests", "run", "waitlist.spec.ts", 0, "Running tests"); });
    this.at(t + 6, function () { s.done("worker-web"); });
    this.at(t + 9, function () { s.done("worker-api"); });
    // As in the Lens's replay: two workers succeed, one is cancelled, then a commit and a push.
    this.at(t + 10.5, function () { s.done("worker-tests", "cancelled"); });
    this.at(t + 12, function () {
      s.act("parent", "square", "run", "", 0, "Committing");
      s.repoOp("commit");
    });
    this.at(t + 13, function () {
      s.act("parent", "square", "run", "", 0, "Pushing to origin");
      s.repoOp("push");
    });
    this.at(t + 16, function () {
      s.ended = true;
      s.act("parent", "square", "idle", "", 0, "Done");
      s.emit({ type: "session_end", sessionId: "web-sim-" + s.run });
    });
  };

  TG.DummySession = DummySession;
})();
