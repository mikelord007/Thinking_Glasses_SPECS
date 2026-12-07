/* Thinking Glasses web preview: wires the dummy session to the city and the page. */
(function () {
  "use strict";
  var TG = window.TG;
  var $ = function (id) { return document.getElementById(id); };
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  var toastTimer = 0;
  function toast(text, ms) {
    var t = $("toast");
    t.textContent = text;
    t.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("on"); }, ms || 3800);
  }

  function hasWebGL() {
    try {
      var c = document.createElement("canvas");
      return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
    } catch (e) { return false; }
  }

  function scrollToPreview() {
    $("preview").scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }

  // ---- No WebGL: screenshots instead -------------------------------------------
  if (!window.THREE || !hasWebGL()) {
    $("fallback").hidden = false;
    $("scene").style.display = "none";
    $("mode-tag").hidden = true;
    $("hint").textContent = "The 3D simulation needs WebGL, which this browser does not offer.";
    $("rail-status").textContent = "Not running: no WebGL in this browser.";
    $("wheel").hidden = true;
    $("restart-btn").hidden = true; $("pause-btn").hidden = true;
    $("card").innerHTML = '<p class="card-empty">The session runs inside the 3D simulation, so it is not playing here.</p>';
    Array.prototype.forEach.call(document.querySelectorAll("[data-go]"), function (b) {
      b.addEventListener("click", scrollToPreview);
    });
    return;
  }

  // ---- State ---------------------------------------------------------------------
  var agents = {};
  var order = [];
  var selected = null; // { type: "agent" | "district" | "commit" | "show" | "settings" | "session", id }
  var q = { open: false, request: null, choice: null, sending: false };
  var show = null;
  var soundOn = false, audio = null;
  var themeIndex = Math.max(0, TG.THEME_ORDER.indexOf(TG.DEFAULT_THEME));
  var started = false, visible = false;

  var city = new TG.City($("scene"), $("labels"), {
    reducedMotion: reduced,
    onBubble: function () { openQuestion(); },
  });
  var session = new TG.DummySession(onEvent);

  // ---- Session events → city and page ----------------------------------------------
  function activityText(e) {
    var f = e.file || "";
    switch (e.action) {
      case "edit": return "Editing " + f;
      case "read": return "Reading " + f;
      case "run": return e.detail || ("Running " + f);
      case "think": return e.detail || "Thinking";
      default: return e.detail || "Idle";
    }
  }

  function onEvent(e) {
    logEvent(e);
    var a = agents[e.agentId];
    switch (e.type) {
      case "session_start":
        agents = {}; order = [];
        city.newCommit = false;
        city.reset(e.districts);
        closeQuestion(true);
        q = { open: false, request: null, choice: null, sending: false };
        if (selected && (selected.type === "agent" || selected.type === "district" || selected.type === "commit")) { selected = null; renderCard(); }
        setStatus("Starting: the parent agent is reading the task.");
        $("rail-task").textContent = e.task;
        break;
      case "agent_spawn":
        agents[e.agentId] = { id: e.agentId, role: e.role, label: e.label, task: e.task || "", now: "Arriving", last: "", status: "working" };
        order.push(e.agentId);
        city.spawnAgent(e.agentId, e.role, e.label);
        break;
      case "agent_activity":
        if (!a) break;
        var text = activityText(e);
        if (a.now !== text) { a.last = a.now === "Arriving" ? "" : a.now; a.now = text; }
        city.setChip(e.agentId, text);
        city.activity(e.agentId, e.building, e.path, e.lines);
        if (e.agentId === "worker-web" && e.file === "JoinWaitlistButton.tsx" && e.action === "edit") {
          setTimeout(function () { city.updateWeb({ shot: 2, button: true }); }, 1200);
        }
        if (e.agentId === "worker-web" && e.file === "EventPage.tsx" && e.action === "edit") {
          setTimeout(function () { city.updateWeb({ shot: city.webState.shot + 1 }); }, 1200);
        }
        break;
      case "file_added":
        city.addFile(e.district, e.file);
        break;
      case "input_request":
        q.request = e; q.choice = null; q.sending = false;
        if (a) { a.status = "asking"; a.now = "Waiting for your answer"; }
        city.setAsking(e.agentId, true);
        city.setChip(e.agentId, "");
        chime();
        toast("The API worker has a question. Click the “?”.", 5200);
        break;
      case "input_ack":
        setQState("Sent");
        setTimeout(function () { closeQuestion(true); }, 1400);
        break;
      case "resume":
        if (a) { a.status = "working"; a.last = "Got your answer: " + session.answer; }
        city.setAsking(e.agentId, false);
        q.request = null;
        break;
      case "agent_done":
        if (!a) break;
        a.status = e.outcome === "cancelled" ? "cancelled" : e.outcome === "failed" ? "failed" : "done";
        a.last = a.now; a.now = a.status === "done" ? "Finished, left the city" : "Cancelled, left the city";
        city.setChip(e.agentId, "");
        (a.status === "done" ? city.exitPortal : city.puff).call(city, e.agentId, function () { city.removeAgent(e.agentId); });
        break;
      case "repo_op":
        if (e.op === "clone") city.rain(true, "clone from origin");
        else if (e.op === "pull") city.rain(false, "pull from origin");
        else if (e.op === "push") city.bolt("origin");
        else if (e.op === "commit") {
          city.addCommit();
          toast("Committed: a new station on the Git railway.", 4200);
        }
        break;
      case "session_end":
        break;
    }
    renderAgents();
    updateStatus();
    if (selected && (selected.type === "agent" || selected.type === "district" || selected.type === "session")) renderCard();
  }

  function setStatus(t, waiting) {
    var s = $("rail-status");
    s.textContent = t;
    s.classList.toggle("waiting", !!waiting);
  }
  function updateStatus() {
    if (session.ended) return setStatus("Finished, committed and pushed. Restart to watch again.");
    if (session.requestOpen && !session.answered) return setStatus("Waiting for you: the API worker has a question.", true);
    var n = order.filter(function (id) { return agents[id] && agents[id].role === "worker" && agents[id].status !== "done" && agents[id].status !== "cancelled"; }).length;
    if (n) setStatus(n + (n === 1 ? " worker" : " workers") + " busy" + (session.paused ? " (paused)" : "") + ".");
  }

  // ---- Event log -----------------------------------------------------------------------
  function logEvent(e) {
    var parts = [];
    Object.keys(e).forEach(function (k) {
      if (k === "type" || k === "seq" || k === "provider" || k === "sessionId") return;
      var v = e[k];
      if (k === "districts") v = v.length + " districts, " + v.reduce(function (n, d) { return n + d.files.length; }, 0) + " files";
      else if (k === "file" && typeof v === "object") v = v.path;
      else if (Array.isArray(v)) v = "[" + v.join(" | ") + "]";
      parts.push(k + ": " + v);
    });
    var li = document.createElement("li");
    li.innerHTML = "<b>" + esc(e.type) + "</b> " + esc(parts.join(", "));
    var list = $("feed");
    list.insertBefore(li, list.firstChild);
    while (list.children.length > 60) list.removeChild(list.lastChild);
  }

  // ---- Agents list ---------------------------------------------------------------------------
  function renderAgents() {
    var ul = $("agents");
    var html = "";
    order.forEach(function (id) {
      var a = agents[id];
      var cls = a.role === "parent" ? "parent" : a.status === "asking" ? "ask" : a.status === "done" || a.status === "cancelled" ? "gone" : "";
      var pressed = selected && selected.type === "agent" && selected.id === id;
      html += '<li><button type="button" class="agent-btn" data-agent="' + id + '" aria-pressed="' + (pressed ? "true" : "false") + '">' +
        '<span class="agent-dot ' + cls + '" aria-hidden="true"></span><span class="agent-name">' + esc(a.label) + "</span>" +
        '<span class="agent-doing">' + esc(a.now) + "</span></button></li>";
    });
    ul.innerHTML = html || '<li class="card-empty">No agents yet.</li>';
  }
  $("agents").addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-agent]");
    if (!b) return;
    selectAgent(b.getAttribute("data-agent"), true);
  });

  function selectAgent(id, focusCam) {
    selected = { type: "agent", id: id };
    if (city.selectedDistrict) city.selectDistrict(null);
    if (focusCam && city.agents[id]) city.focusAgent(id);
    renderAgents();
    renderCard();
    revealCard();
  }

  // ---- The card in the rail --------------------------------------------------------------------
  function revealCard() {
    var rail = document.querySelector(".rail"), card = $("card");
    if (rail.scrollHeight > rail.clientHeight) rail.scrollTop = Math.max(0, card.offsetTop - 12);
  }
  function renderCard() {
    var card = $("card");
    syncPanels();
    if (!selected) { card.innerHTML = '<p class="card-empty">Click a figure or a district, or pick an agent.</p>'; return; }
    if (selected.type === "settings") {
      var label = TG.THEMES[TG.THEME_ORDER[themeIndex]].label;
      card.innerHTML = "<h4>Settings</h4>" +
        '<dl><dt>Theme</dt><dd>' + esc(label) + "</dd><dt>Sound</dt><dd>" + (soundOn ? "On, one chime per question" : "Off") + "</dd></dl>" +
        '<div class="actions"><button type="button" class="btn primary" data-act="theme">Next theme</button>' +
        '<button type="button" class="btn" data-act="sound" aria-pressed="' + soundOn + '">' + (soundOn ? "Sound off" : "Sound on") + "</button>" +
        '<button type="button" class="btn" data-act="close">Close</button></div>';
      return;
    }
    if (selected.type === "session") {
      card.innerHTML = "<h4>Session</h4>" +
        '<p class="note" style="margin-top:0">A scripted replay. In the Lens this card switches between Start Replay and Go Live.</p>' +
        '<p class="note">' + esc($("rail-status").textContent) + "</p>" +
        '<div class="actions"><button type="button" class="btn primary" data-act="restart">Restart</button>' +
        '<button type="button" class="btn" data-act="pause" aria-pressed="' + !!session.paused + '">' + (session.paused ? "Resume" : "Pause") + "</button>" +
        '<button type="button" class="btn" data-act="close">Close</button></div>';
      return;
    }
    if (selected.type === "agent") {
      var a = agents[selected.id];
      if (!a) { selected = null; return renderCard(); }
      var role = a.role === "parent" ? "Parent agent, in the town square" : "Worker (subagent)";
      var html = "<h4>" + esc(a.label) + "</h4><dl>" +
        "<dt>Role</dt><dd>" + role + "</dd>" +
        "<dt>Task</dt><dd>" + esc(a.task) + "</dd>" +
        "<dt>Model</dt><dd>None, this one is a script. In the Lens: the model the session reports for it.</dd>" +
        "<dt>Now</dt><dd>" + esc(a.now) + "</dd>" +
        (a.last ? "<dt>Last</dt><dd>" + esc(a.last) + "</dd>" : "") + "</dl>";
      html += '<div class="actions">';
      if (a.status === "asking") html += '<button type="button" class="btn primary" data-act="open-q">Open the question</button>';
      if (city.agents[a.id]) html += '<button type="button" class="btn" data-act="follow">Look at it</button>';
      html += '<button type="button" class="btn" data-act="close">Close</button></div>';
      card.innerHTML = html;
      return;
    }
    if (selected.type === "district") {
      var d = city.districts[selected.id];
      if (!d) { selected = null; return renderCard(); }
      var activeFiles = {};
      Object.keys(d.active).forEach(function (k) { activeFiles[d.active[k]] = k; });
      var files = d.files.slice().sort(function (x, y) { return y.lines - x.lines; });
      var links = TG.LINKS.filter(function (l) { return l.from === d.id || l.to === d.id; }).slice(0, 2).map(function (l) {
        var other = city.districts[l.from === d.id ? l.to : l.from];
        return l.from === d.id ? "imports " + other.name : "imported by " + other.name;
      });
      var h = "<h4>" + esc(d.name) + "</h4><dl><dt>Folder</dt><dd class=\"mono\">" + esc(d.path) + "/</dd>" +
        "<dt>Buildings</dt><dd>" + d.files.length + " files, tallest first</dd>" +
        (city.views.arch ? "<dt>Links</dt><dd>" + esc(links.join(", ") || "No verified links") + "</dd>" : "") + "</dl>";
      h += '<ul class="files">' + files.map(function (f) {
        var who = activeFiles[f.path] ? agents[activeFiles[f.path]] : null;
        return '<li class="' + (who ? "on" : "") + '"><span class="mono">' + esc(f.name) + "</span><span>" + f.lines + " lines" + (who ? ", " + esc(who.label) : "") + "</span></li>";
      }).join("") + "</ul>";
      h += '<p class="note">Height follows line count. Highlighted: a worker is on it.</p>';
      h += '<div class="actions"><button type="button" class="btn" data-act="close">Close district</button></div>';
      card.innerHTML = h;
      return;
    }
    if (selected.type === "commit") {
      var cm = city.commits[selected.id];
      card.innerHTML = "<h4>" + esc(cm.subject) + "</h4><dl><dt>Commit</dt><dd class=\"mono\">" + esc(cm.hash) + "</dd><dt>Branch</dt><dd>" + esc(cm.branch) + "</dd></dl>" +
        '<ul class="files">' + cm.files.map(function (f) { return '<li><span class="mono">' + esc(f) + "</span></li>"; }).join("") + "</ul>" +
        '<p class="note">Amber pins mark the buildings this commit changed.</p>' +
        '<div class="actions"><button type="button" class="btn" data-act="close">Clear</button></div>';
      return;
    }
    if (selected.type === "show") renderShow();
  }

  $("card").addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-act]");
    if (!b) return;
    var act = b.getAttribute("data-act");
    if (act === "close") {
      if (selected && selected.type === "district") city.selectDistrict(null);
      if (selected && selected.type === "commit") city.clearPins();
      selected = null; show = null; renderAgents(); renderCard();
    } else if (act === "open-q") openQuestion();
    else if (act === "follow" && selected) city.focusAgent(selected.id);
    else if (act === "theme") nextTheme();
    else if (act === "sound") toggleSound();
    else if (act === "restart") restart();
    else if (act === "pause") togglePause();
    else showAction(act);
  });

  // ---- Picking in the 3D view ---------------------------------------------------------------------
  var canvas = $("scene"), down = null, hoverPending = false, lastMove = null;
  canvas.addEventListener("pointerdown", function (e) { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", function (e) {
    if (!down) return;
    var moved = Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y);
    down = null;
    if (moved > 6) return;
    var pick = city.pickAt(e.clientX, e.clientY);
    if (!pick) return;
    if (pick.type === "agent") {
      if (agents[pick.id] && agents[pick.id].status === "asking") openQuestion();
      selectAgent(pick.id, false);
    } else if (pick.type === "district") {
      if (selected && selected.type === "district" && selected.id === pick.id) {
        city.selectDistrict(null); selected = null;
      } else {
        city.selectDistrict(pick.id); selected = { type: "district", id: pick.id };
      }
      renderAgents(); renderCard();
    } else if (pick.type === "commit" && city.views.git) {
      var cm = city.commits[pick.index];
      if (selected && selected.type === "commit" && selected.id === pick.index) { city.clearPins(); selected = null; }
      else { city.showPins(cm); selected = { type: "commit", id: pick.index }; }
      renderCard();
    }
  });
  canvas.addEventListener("pointermove", function (e) {
    if (e.buttons) return;
    lastMove = e;
    if (hoverPending) return;
    hoverPending = true;
    requestAnimationFrame(function () {
      hoverPending = false;
      var p = city.pickAt(lastMove.clientX, lastMove.clientY);
      canvas.classList.toggle("pointing", !!p && (p.type !== "commit" || city.views.git));
    });
  });

  // ---- Question card ---------------------------------------------------------------------------------
  function openQuestion() {
    var r = q.request;
    if (!r || session.answered) return;
    q.open = true;
    $("qcard-asker").textContent = (agents[r.agentId] ? agents[r.agentId].label : "A worker") + " asks";
    $("qcard-q").textContent = r.question;
    var box = $("qcard-options");
    box.innerHTML = "";
    r.options.forEach(function (o) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "qopt"; b.textContent = o;
      b.setAttribute("role", "radio"); b.setAttribute("aria-checked", "false");
      b.addEventListener("click", function () { choose(o); });
      box.appendChild(b);
    });
    $("qcard-text").value = "";
    $("qcard-text").disabled = false;
    q.choice = null;
    setQState("");
    syncSend();
    $("qcard").hidden = false;
    $("toast").classList.remove("on");
    city.setBubbleSuppressed(true);
    box.firstChild.focus();
  }
  function choose(o) {
    if (q.sending) return;
    q.choice = o;
    $("qcard-text").value = "";
    Array.prototype.forEach.call($("qcard-options").children, function (b) { b.setAttribute("aria-checked", b.textContent === o ? "true" : "false"); });
    syncSend();
  }
  function syncSend() {
    var text = $("qcard-text").value.trim();
    var btn = $("qcard-send");
    btn.disabled = q.sending || (!q.choice && !text);
    btn.textContent = q.choice ? "Send “" + q.choice + "”" : text ? "Send your answer" : "Pick an answer, then send it";
  }
  $("qcard-text").addEventListener("input", function () {
    if ($("qcard-text").value.trim()) {
      q.choice = null;
      Array.prototype.forEach.call($("qcard-options").children, function (b) { b.setAttribute("aria-checked", "false"); });
    }
    syncSend();
  });
  $("qcard-text").addEventListener("keydown", function (e) { if (e.key === "Enter" && !$("qcard-send").disabled) sendAnswer(); });
  $("qcard-send").addEventListener("click", sendAnswer);
  function sendAnswer() {
    var answer = q.choice || $("qcard-text").value.trim();
    if (!answer || !q.request) return;
    if (session.sendAnswer(q.request.requestId, answer)) {
      q.sending = true;
      $("qcard-text").disabled = true;
      Array.prototype.forEach.call($("qcard-options").children, function (b) { b.disabled = true; });
      setQState("Sending…");
      syncSend();
    }
  }
  function setQState(t) { $("qcard-state").textContent = t; }
  function closeQuestion(silent) {
    var wasOpen = !$("qcard").hidden;
    $("qcard").hidden = true;
    q.open = false;
    city.setBubbleSuppressed(false);
    if (wasOpen && !silent && city.bubbleAgent) city.bubbleEl.focus();
  }
  $("qcard-close").addEventListener("click", function () { closeQuestion(false); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && q.open) closeQuestion(false); });

  // ---- Sound -------------------------------------------------------------------------------------------
  function chime() {
    if (!soundOn || !audio) return;
    var t0 = audio.currentTime;
    [880, 1318.5].forEach(function (f, i) {
      var o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.16 + 0.9);
      o.connect(g); g.connect(audio.destination);
      o.start(t0 + i * 0.16); o.stop(t0 + i * 0.16 + 1);
    });
  }
  function toggleSound() {
    soundOn = !soundOn;
    if (soundOn && !audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; } }
    if (soundOn) { chime(); toast("Sound on: one soft chime when a worker asks."); }
    if (selected && selected.type === "settings") renderCard();
  }

  // ---- The menu: fans upward from the bottom of the view, like the Lens's ----------------------------------
  // One round launcher; seven round entries on a half circle around it, constant radius,
  // even angles (Web at the left, over the top, to Session at the right), as in ThinkingGlassesRadialMenu.ts.
  var wheel = $("wheel"), wheelToggle = $("wheel-toggle");
  var wheelItems = Array.prototype.slice.call(wheel.querySelectorAll(".wheel-item"));
  function layoutWheel() {
    var w = $("stage").clientWidth || 800, h = $("stage").clientHeight || 600;
    var disc = w < 600 ? 42 : 52;
    // Leave room for the side labels ("Web", "Session") and keep the arc well inside the view.
    var r = Math.max(96, Math.min(170, w / 2 - disc / 2 - 34, h * 0.42));
    var n = wheelItems.length;
    wheelItems.forEach(function (b, i) {
      var a = Math.PI - (i * Math.PI) / (n - 1);
      b.style.setProperty("--x", (Math.cos(a) * r).toFixed(1) + "px");
      b.style.setProperty("--y", (-Math.sin(a) * r).toFixed(1) + "px");
    });
  }
  layoutWheel();
  window.addEventListener("resize", layoutWheel);
  function wheelOpen() { return wheel.classList.contains("open"); }
  function setWheel(open) {
    wheel.classList.toggle("open", open);
    wheelToggle.setAttribute("aria-expanded", open ? "true" : "false");
    wheelToggle.setAttribute("aria-label", open ? "Close the menu" : "Menu");
    wheelItems.forEach(function (b) { b.tabIndex = open ? 0 : -1; });
  }
  setWheel(false);
  wheelToggle.addEventListener("click", function () {
    var open = !wheelOpen();
    setWheel(open);
    if (open) { layoutWheel(); wheelItems[0].focus({ preventScroll: true }); }
  });
  wheel.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && wheelOpen()) { e.stopPropagation(); setWheel(false); wheelToggle.focus(); return; }
    var i = wheelItems.indexOf(document.activeElement);
    if (i < 0 || !wheelOpen()) return;
    var n = wheelItems.length, next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % n;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i - 1 + n) % n;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    if (next >= 0) { e.preventDefault(); wheelItems[next].focus({ preventScroll: true }); }
  });
  document.addEventListener("pointerdown", function (e) {
    if (wheel.classList.contains("open") && !wheel.contains(e.target)) setWheel(false);
  });
  function wheelPick() { setWheel(false); wheelToggle.focus(); }
  function syncWheelDot() {
    var any = document.querySelector('.wheel-item[aria-pressed="true"]');
    wheelToggle.classList.toggle("has-on", !!any);
  }

  var viewSpots = { web: "web", model: "model", git: "git", arch: "city" };
  Array.prototype.forEach.call(document.querySelectorAll("[data-view]"), function (b) {
    b.addEventListener("click", function () { toggleView(b.getAttribute("data-view")); wheelPick(); });
  });
  Array.prototype.forEach.call(document.querySelectorAll("[data-panel]"), function (b) {
    b.addEventListener("click", function () {
      var p = b.getAttribute("data-panel");
      if (selected && selected.type === p) selected = null;
      else { if (selected && selected.type === "show") { show = null; setPressed("show", false); } selected = { type: p }; }
      renderAgents(); renderCard(); revealCard();
      wheelPick();
    });
  });
  function syncPanels() {
    ["settings", "session"].forEach(function (p) {
      var b = document.querySelector('[data-panel="' + p + '"]');
      if (b) b.setAttribute("aria-pressed", selected && selected.type === p ? "true" : "false");
    });
    if (!(selected && selected.type === "show")) setPressed("show", false);
    syncWheelDot();
  }
  function setPressed(view, on) {
    var b = document.querySelector('[data-view="' + view + '"]');
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    syncWheelDot();
  }
  function toggleView(view, forceOn) {
    if (view === "show") {
      if (selected && selected.type === "show" && !forceOn) { selected = null; show = null; setPressed("show", false); renderCard(); return; }
      openShow();
      return;
    }
    var on = forceOn ? true : !city.views[view];
    city.setView(view, on);
    setPressed(view, on);
    if (on) city.flyTo(viewSpots[view]);
    if (view === "web" && on) toast("Web output: the project’s page, here a drawn stand-in.");
    if (view === "model" && on) toast("3D output: the exported model on a plinth.");
    if (view === "git" && on) toast("Git: one station per commit. Click one to see what it changed.");
    if (view === "arch" && on) toast("Architecture: arcs point from a district to the one it imports.");
    if (view === "git" && !on && selected && selected.type === "commit") { selected = null; renderCard(); }
    if (view === "arch" && selected && selected.type === "district") renderCard();
  }

  function nextTheme() {
    themeIndex = (themeIndex + 1) % TG.THEME_ORDER.length;
    var id = TG.THEME_ORDER[themeIndex], label = TG.THEMES[id].label;
    city.setTheme(id);
    toast("Theme: " + label + ". Everything stays where it was.");
    if (selected && selected.type === "settings") renderCard();
  }

  function togglePause() {
    session.paused = !session.paused;
    $("pause-btn").textContent = session.paused ? "Resume" : "Pause";
    $("pause-btn").setAttribute("aria-pressed", session.paused ? "true" : "false");
    updateStatus();
    if (selected && selected.type === "session") renderCard();
  }
  $("pause-btn").addEventListener("click", togglePause);
  $("restart-btn").addEventListener("click", restart);
  function restart() {
    session.paused = false;
    $("pause-btn").textContent = "Pause";
    $("pause-btn").setAttribute("aria-pressed", "false");
    $("feed").innerHTML = "";
    if (selected && (selected.type === "agent" || selected.type === "district" || selected.type === "commit")) selected = null;
    renderCard();
    started = true;
    session.start();
  }

  // ---- Show the agent ---------------------------------------------------------------------------------
  function openShow() {
    var snap = city.snapshot();
    show = { step: "mark", snap: snap, box: null, meas: null, words: "", colourAction: false, sent: false, reply: "" };
    selected = { type: "show" };
    setPressed("show", true);
    renderAgents();
    renderCard();
    revealCard();
    var img = new Image();
    img.onload = function () { show.img = img; drawShot(); };
    img.src = snap.url;
  }
  function renderShow() {
    var card = $("card"), s = show;
    if (!s) return;
    if (s.step === "mark") {
      card.innerHTML = "<h4>Show the agent</h4>" +
        '<p class="note" style="margin-top:0">A frozen frame, as the Lens freezes the camera. Click the thing you mean.</p>' +
        '<div class="shot" id="shot"><canvas id="shot-canvas" width="480" height="300" aria-label="Frozen frame. Click to mark a spot."></canvas></div>' +
        '<p class="note" id="meas" aria-live="polite">' + (s.meas ? measText(s.meas) : "Nothing marked yet.") + "</p>" +
        '<label class="note" for="show-words" style="display:block;margin:8px 0 4px">Your question or instruction</label>' +
        '<input type="text" id="show-words" maxlength="200" placeholder="What is this, and what colour is it?" value="' + esc(s.words) + '">' +
        '<div class="actions">' +
        '<button type="button" class="btn primary" data-act="show-review"' + (s.box && s.words.trim() ? "" : " disabled") + ">Review</button>" +
        '<button type="button" class="btn" data-act="show-colour"' + (s.box ? "" : " disabled") + ">Page colour</button>" +
        '<button type="button" class="btn" data-act="show-centre">Mark the centre</button>' +
        '<button type="button" class="btn" data-act="show-retake">Retake</button>' +
        '<button type="button" class="btn" data-act="close">Close</button></div>';
      var cv = $("shot-canvas");
      cv.addEventListener("click", function (e) {
        var r = cv.getBoundingClientRect();
        mark((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      });
      $("show-words").addEventListener("input", function () {
        s.words = this.value;
        var rv = card.querySelector('[data-act="show-review"]');
        if (rv) rv.disabled = !(s.box && s.words.trim());
      });
      drawShot();
    } else if (s.step === "review") {
      var sz = Math.round(Math.min(s.snap.w, s.snap.h) * 0.14);
      card.innerHTML = "<h4>Send this to the parent agent?</h4>" +
        '<p style="margin:4px 0 6px">“' + esc(s.words) + "”</p>" +
        '<p class="note" style="margin:0 0 6px">' + measText(s.meas) + "</p>" +
        '<p class="note" style="margin:0">With: picture ' + s.snap.w + "×" + s.snap.h + " + marked part " + sz + "×" + sz + ", from this web simulation.</p>" +
        (s.sent ? '<p class="note ok">' + esc(s.sentText) + "</p>" : "") +
        (s.reply ? '<div class="reply">' + s.reply + "</div>" : "") +
        '<div class="actions">' +
        (s.sent ? '<button type="button" class="btn" data-act="show-again">Show something else</button><button type="button" class="btn" data-act="close">Close</button>'
          : '<button type="button" class="btn primary" data-act="show-send">Send</button><button type="button" class="btn" data-act="show-back">Back</button>') +
        "</div>";
    }
  }
  function drawShot() {
    var cv = $("shot-canvas");
    if (!cv || !show || !show.img) return;
    var img = show.img;
    cv.width = 480; cv.height = Math.round((480 * img.height) / img.width);
    var c = cv.getContext("2d");
    c.drawImage(img, 0, 0, cv.width, cv.height);
    if (show.box) {
      var b = show.box, side = Math.min(cv.width, cv.height) * 0.14;
      c.lineWidth = 5; c.strokeStyle = "#ffb52e";
      c.strokeRect(b.u * cv.width - side / 2, b.v * cv.height - side / 2, side, side);
    }
  }
  function mark(u, v) {
    var s = show;
    if (!s || !s.img) return;
    s.box = { u: u, v: v };
    // Average colour inside the box, from the frozen frame itself.
    var tmp = document.createElement("canvas");
    tmp.width = s.img.width; tmp.height = s.img.height;
    var c = tmp.getContext("2d");
    c.drawImage(s.img, 0, 0);
    var side = Math.round(Math.min(tmp.width, tmp.height) * 0.14);
    var x0 = Math.max(0, Math.round(u * tmp.width - side / 2)), y0 = Math.max(0, Math.round(v * tmp.height - side / 2));
    var data = c.getImageData(x0, y0, Math.min(side, tmp.width - x0), Math.min(side, tmp.height - y0)).data;
    var rr = 0, gg = 0, bb = 0, n = 0;
    for (var i = 0; i < data.length; i += 16) { rr += data[i]; gg += data[i + 1]; bb += data[i + 2]; n++; }
    var hex = "#" + [rr, gg, bb].map(function (x) { return ("0" + Math.round(x / n).toString(16)).slice(-2); }).join("").toUpperCase();
    // Distance, size and surface from the scene behind the frame, like depth + intrinsics + world query.
    var hit = city.measure(s.snap.camera, u * 2 - 1, -(v * 2 - 1));
    var meas = { colour: hex, distance: null, size: null, surface: null, what: "" };
    if (hit) {
      meas.distance = hit.distance;
      var fov = (s.snap.camera.fov * Math.PI) / 180;
      meas.size = (side / s.img.height) * 2 * Math.tan(fov / 2) * hit.distance;
      if (hit.normal) { var ny = Math.abs(hit.normal.y); meas.surface = ny > 0.85 ? "horizontal" : ny < 0.3 ? "vertical" : "sloped"; }
      meas.what = { desk: "desk", laptop: "laptop", city: "city", board: "web board", pedestal: "pedestal", agent: "figure" }[hit.what] || "";
    }
    s.meas = meas;
    renderShow();
  }
  function measText(m) {
    if (!m) return "";
    var bits = ['<span class="swatch" style="background:' + m.colour + '"></span>' + m.colour];
    if (m.distance != null) bits.push(Math.round(m.distance) + " cm away");
    else bits.push("No depth at the marked spot");
    if (m.size != null) bits.push("about " + m.size.toFixed(1) + " × " + m.size.toFixed(1) + " cm");
    bits.push(m.surface ? m.surface + " surface" : "Surface not measured");
    return bits.join(", ");
  }
  function showAction(act) {
    var s = show;
    if (!s) return;
    if (act === "show-centre") mark(0.5, 0.5);
    else if (act === "show-retake") openShow();
    else if (act === "show-review") { s.step = "review"; renderShow(); }
    else if (act === "show-colour") {
      var thing = (s.words || "").trim() || s.meas.what || "room";
      s.words = "Change the page background to " + s.meas.colour + ", sampled from the " + thing + ".";
      s.colourAction = true;
      s.step = "review"; renderShow();
    } else if (act === "show-back") { s.step = "mark"; renderShow(); }
    else if (act === "show-again") openShow();
    else if (act === "show-send") {
      s.sent = true;
      s.sentText = "Sent. The scripted parent agent has it, with 2 pictures and the measurements.";
      renderShow();
      city.setChip("parent", "Looking at your picture");
      setTimeout(function () {
        if (show !== s) return;
        var m = s.meas;
        if (s.colourAction) {
          s.reply = "<strong>Scripted reply.</strong> Changing the page background to " + esc(m.colour) + ". Watch the Web output board.";
          city.setView("web", true); setPressed("web", true); city.flyTo("web");
          setTimeout(function () {
            city.updateWeb({ bg: m.colour.toLowerCase(), shot: city.webState.shot + 1, note: "Page background is now " + m.colour + ", as sampled" });
            toast("The board’s new screenshot matches the sampled colour.");
          }, 1800);
        } else {
          s.reply = "<strong>Scripted reply.</strong> This stand-in only repeats what it got: " +
            (m.what ? "the " + esc(m.what) + ", " : "") + (m.surface ? "a " + m.surface + " surface " : "a spot ") +
            (m.distance != null ? "about " + Math.round(m.distance) + " cm away" : "with no depth") + ", colour " + esc(m.colour) +
            ". In a live session, the parent agent opens both pictures and answers in its own words.";
        }
        renderShow();
        var p = agents.parent;
        city.setChip("parent", p ? p.now : "");
      }, 1600);
    }
  }

  // ---- Feature buttons further down the page -----------------------------------------------------------
  Array.prototype.forEach.call(document.querySelectorAll("[data-go]"), function (b) {
    b.addEventListener("click", function () {
      var go = b.getAttribute("data-go");
      scrollToPreview();
      ensureStarted();
      setTimeout(function () { goTo(go); }, reduced ? 0 : 450);
    });
  });
  function goTo(go) {
    if (go === "city") { city.flyTo("city"); toast("Folders are districts, files are buildings. Click a district."); }
    else if (go === "agent") {
      var id = agents["worker-web"] && city.agents["worker-web"] ? "worker-web" : agents["worker-api"] && city.agents["worker-api"] ? "worker-api" : "parent";
      if (agents[id]) selectAgent(id, true); else toast("The workers arrive in a moment.");
    } else if (go === "question") {
      if (session.requestOpen && !session.answered) { city.flyTo("question"); openQuestion(); }
      else if (session.answered || session.ended) toast("The question was already answered. Restart the session to see it again.", 4600);
      else { session.skipToQuestion(); city.flyTo("question"); toast("Skipping ahead: the API worker is about to ask."); }
    } else if (go === "show") openShow();
    else if (go === "web") toggleView("web", true);
    else if (go === "model") toggleView("model", true);
    else if (go === "git") toggleView("git", true);
    else if (go === "theme") nextTheme();
    else if (go === "menu") { setWheel(true); layoutWheel(); wheelItems[0].focus({ preventScroll: true }); }
    else if (go === "effects") { restart(); toast("Rain for the clone and pull now; portals, a puff and a push bolt after you answer.", 5200); }
  }

  // ---- Start when the preview is on screen; render only while it is ---------------------------------------
  function ensureStarted() {
    if (started) return;
    started = true;
    session.start();
  }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      visible = en.isIntersecting;
      if (en.intersectionRatio > 0.3) ensureStarted();
    });
  }, { threshold: [0, 0.3, 0.6] });
  io.observe($("stage"));

  function resize() { city.resize(); }
  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe($("stage"));
  resize();

  var last = performance.now(), clock = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    var dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!visible || document.hidden) return;
    clock += dt;
    session.update(dt);
    city.frame(dt, clock);
  }
  // Draw the empty desk once so the stage is never blank, then run.
  city.frame(0, 0);
  requestAnimationFrame(loop);

  // Test hook for automated screenshots only.
  TG.debug = { session: session, city: city, openQuestion: openQuestion, agents: function () { return agents; }, goTo: goTo };
})();
