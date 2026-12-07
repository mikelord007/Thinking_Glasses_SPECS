---
status: approved
---

# Design brief: Thinking Glasses

## The one spatial moment
I'm coding with my editor in front of me while a coding agent and its subagents work on my repo. A worker in the miniature city on my desk raises its hand because it needs a decision from me. I pinch its "?" bubble, read the actual question from the session, pick an answer with one more pinch, and see it get back to work.

## Why it belongs on glasses
- Uses: draws in the world (a city on my desk, beside my laptop, with buildings that stay in consistent places); leaves your body free (eyes stay on the editor until a worker needs me).
- Why it's better than the phone or laptop version: I keep my editor in front of me and give the agent my attention exactly when it needs it, without reading terminal history. Buildings represent actual parts of my repository and stay put, so after a few minutes I know where to look.

## Product or overlay
- Type: product. The city is the experience; it is driven by a coding session's events.
- What the real version would sense: nothing through the camera. Its input is a live feed of events from one coding session (parent agent, subagents, what each is doing, requests for my input), and my real desk as the surface.
- Stand-in for the preview:
  - **Virtual desk and laptop.** A virtual desk at real size with a simple laptop stand-in, since the preview can't find my real desk.
  - **Replay mode, clearly labeled "Replay".** A scripted session, shaped exactly like real session events so a live feed can replace the script without changing the city. Done criteria 1 to 3 are checked against it.
  - **Live mode, clearly labeled "Live".** A build goal, not a stand-in. See "Live integration".

### The replay scenario
- Project: a small event-booking app. Task: add a waitlist for sold-out events.
- Three buildings: **Web**, **API**, **Tests**.
- The parent agent coordinates from the town square.
- Worker 1 adds the "Join waitlist" button in Web. Worker 2 implements the waitlist in API. Worker 3 writes tests in Tests.
- The API worker raises its hand and asks: **"When a spot opens, should I book the next person automatically or ask them to confirm?"**
- Answers: **"Ask them to confirm"** and **"Book automatically"**. I choose "Ask them to confirm".
- After the answer, the replay reaches a resume event: the worker lowers its hand and gets back to work.
- Inside the API building: the waitlist module, with the file the worker is editing highlighted.

### Live integration (build goal)
- Start with **one Claude Code session and its subagents**. Codex should work as an alternative through the same city interface, verified in a separate run with Claude closed.
- **Test the connection early**, before polishing the city.
- Prove the two directions separately:
  1. **Session to Lens:** an actual worker and its activity appear at the right building, and a real request for input shows the same question in the Lens as in the session.
  2. **Lens to session:** an answer chosen in the Lens reaches the selected parent session once.
- **Fallback if Lens-to-session isn't supported for a provider:** the Lens shows the real question, the card says **"Reply in terminal"**, I answer in the terminal, and the worker's hand lowers when the Lens observes work resume. Lens-to-session replies are then marked unverified for that provider.

## Where things live
- Where the user is looking during the main task: straight ahead at the editor on the laptop. To check the city, a glance down and to the right, about an arm's length away.
- **City:** on the virtual desk immediately to the right of the laptop, about 5 cm between the laptop and the nearest edge of the city. Footprint about 35 cm wide by 25 cm deep. Anchored to the desk; it stays where it was placed when I turn back to the editor or walk around.
- **Town square:** at the front of the city. The parent agent stands here.
- **Buildings (Web, API, Tests):** in a shallow arc behind the town square so every worker is visible from my chair. 6 to 9 cm tall. Locations stay consistent. Each building carries a readable name label (default).
- **Workers:** little animated figures about 4 cm tall, standing at the building they are working on. From my chair I must be able to recognize which building a worker is at and whether its hand is raised.
- **"?" bubble:** about 7 cm wide, above the worker that needs me, with a short line connecting it to the worker.
- **Question card:** just above the building of the asking worker (the API building in replay), with two large buttons stacked underneath. Faces the user (default). Text is only read here, after the pinch.
- **Building interior:** shown when the roof is opened; shows the building's modules and highlights the file the worker is editing.
- **Mode label:** a visible "Replay" or "Live" label at the city (default: at the front edge of the city footprint).
- **Out-of-view arrow:** a small arrow at the lower-right edge of the display, pointing toward the city.

## Hands and input
- **Ask a worker what it's waiting on:** point at the "?" bubble. It brightens and the worker gets an outline, so I can tell who I'm about to select. One pinch opens the question card. The pinch is my way of asking "What are you waiting on?"
- **Answer:** point at one of the two large buttons ("Ask them to confirm" / "Book automatically"); it highlights; pinch once.
- **Dismiss the card without answering:** a close button on the card (default). The bubble comes back so I can pick it up later.
- **Peek inside a building:** pinch the building's roof to open it; pinch the roof again to close it.
- **Switch or start a mode:** a control to start the replay scenario and to switch between Replay and Live (default: two large buttons beside the mode label).
- Targets are big and highlight when aimed at. The 4 cm workers are not pinch targets; the 7 cm bubble is.
- Everything works with the preview mouse and with sound off.
- Voice (if any) and the button that does the same job: no voice. The pinch on the bubble replaces asking aloud.

## When things show
- **Buildings and figures:** always on the desk during ordinary work. Nothing else is shown. The only thing that may interrupt my editor view is a new request for my input.
- **"?" bubble:** shows when a worker has a question I can answer. Stays above that worker until I open it or the request clears. If I dismiss the card without answering, the bubble comes back.
- **Question card:** shows only when I pinch the bubble. Looking away does not dismiss it. Once my answer is acknowledged, it briefly shows **"Sent"** and closes.
- **Raised hand:**
  - Replay: lowers when the replay reaches the resume event, and the worker gets back to work.
  - Live: stays up until the session actually resumes, even after "Sent". If I have to answer in the terminal, the card tells me that ("Reply in terminal"), I can dismiss it, and the hand lowers when the Lens observes work resume.
- **Open building:** stays open while I inspect its files. Pinching its roof again closes it.
- **One detail at a time:** selecting a different building or opening a worker's question closes the previous detail.
- If something needs attention out of view: **one soft spatial chime from the city's direction** when a new request arrives. If the city is outside my view, the small arrow appears at the lower-right edge of the display pointing toward it, so I can find the worker with sound muted. The arrow disappears as soon as the worker's "?" bubble comes into view. If I keep coding, it fades after about three seconds. The city stays put, and the chime does not repeat for the same question.

## Done criteria
Each one can be checked in Lens Studio's preview.
1. **Replay: I can read the city from my chair.** I start the waitlist scenario and see a visible **Replay** label, one parent in the town square, and three workers at Web, API, and Tests. I walk around the virtual desk and the city stays put. I click the API roof, see the waitlist file highlighted, and click again to close it.
2. **Replay: I can find the worker while looking away.** I turn the preview toward the laptop before the API worker asks its question. I hear one chime and see an arrow pointing toward the city. I can find the worker with sound muted, too. When its "?" bubble comes into view, the arrow disappears. If I keep looking away, the arrow fades after about three seconds without another chime.
3. **Replay: I can resolve the question with two clicks.** I click the API worker's bubble, which closes any open roof detail and shows the waitlist question. I click **"Ask them to confirm."** I see **"Sent,"** then the worker lowers its hand and resumes when the replay reaches the resume event. I can do the whole sequence with the mouse and sound off.
4. **Live, session to Lens: I can verify who did what.** With **Live** visible, I watch one real Claude Code parent delegate to a subagent. I compare the session output with the Lens and see the same worker perform one identifiable action, such as editing the waitlist file at the API building. When the session explicitly asks for input, I can click the bubble and read the same question in both places. Codex is verified in a separate run with Claude closed.
5. **Live, Lens to session: I can prove my click reached the right session.** I click **"Ask them to confirm"** in the Lens and see that answer arrive once in the selected parent session. The card shows **"Sent"** after acknowledgement, and the hand lowers only when the Lens observes work resume. If replies have to go through the terminal, **"Reply in terminal"** is the accepted fallback for that provider: seeing the worker resume after I answer there proves the incoming feed works, and Lens-to-session replies are marked unverified for that provider.

## Out of scope
- More than one coding session at a time.
- Voice input.
- Any gesture beyond the two that matter for the first build: answer a worker, and look inside a building.
- Finding the real desk or the real laptop; the virtual desk stands in.
- Remembering the city layout between sessions.
- Generating buildings from an arbitrary repository's structure in replay; replay uses the fixed three-building waitlist scenario. How live mode maps repo paths to buildings is an open question below.

## Risks and open questions
- **Live connection (kept by the learner as the priority, despite the concern).** The Lens can't see a coding session by itself. Something outside the Lens has to watch the session, turn it into events, and serve them to the Lens. That bridge is a separate piece from the Lens, and whether the preview can reliably hold a live feed from a process on the laptop is unproven. Test this first. Criteria 4 and 5 depend on it; criteria 1 to 3 do not.
- **Lens-to-session replies** may not be supported by a provider. Fallback is "Reply in terminal", as described above.
- **Codex** goes through the same city interface but is a separate, later verification run.
- **Live requests don't arrive on cue**, so the demo video is recorded in Replay.
- **Mapping live repo paths to buildings** was not decided. Default: Web, API, and Tests buildings matched by folder path, with unmatched activity shown at the town square (default).
- **Small scale.** Workers are 4 cm tall at arm's length. Whether a raised hand reads at a glance is feel unproven; the 7 cm bubble carries the signal and the selection.
- **Narrow view.** The city is likely outside the display while looking at the editor; the chime and arrow carry this. How it feels on real glasses is unproven.
- Dismiss control, mode switch control, building labels, and mode label position are defaults the learner did not choose.

## Build notes for CLAD
- Build for SPECS so it runs and can be demonstrated in Lens Studio's preview. No SPECS device is available.
- Use Spectacles Interaction Kit (SIK) and UI Kit for all interactions, so they work with the mouse in Interactive Preview and with LEAF.
- Build any stand-in exactly as described above, and keep it obvious in the scene.
- Use real-world scale in centimeters. Keep content inside the user's view during the main task.
- The display is additive: black renders as transparent. Don't rely on black or very dark content to be seen; keep text light and readable from where the user stands.
- Get the basic flow working first, then add detail.
- Write LEAF scenarios for each done criterion, run them in preview, and report which pass. Say which criteria have no test.
- Don't record, identify, or follow people.

## After the build: judge it
This part is for you, after CLAD finishes.

1. **Does it work?** Ask your agent which LEAF tests passed and which done criteria have no test.
2. **Walk around it.** Open the preview in Interactive Preview. Use WASD to move, Q and E to go down and up, and right-drag (or hold Shift) to look around. Clicking acts as a pinch. Stand where a user would and look at the task.
3. **Ask the three questions.**
   - Does it use what I'm looking at?
   - Does it put something in my space, where it belongs?
   - Does it free my hands or let me keep my eyes up?
   - Would it be just as good on a phone? If so, what would make it need the glasses?
4. **Check comfort.**
   - Everything I need is in view while I do the task. Nothing sits at the edges, behind me, or stuck to my face.
   - Every control is within reach of someone standing there.
   - Text reads easily from where I stand. No dark UI disappearing.
   - Things show when needed and get out of the way.
5. **Label what you know.** Write "logic proven" next to anything the tests and preview show working, and "feel unproven" next to anything only real glasses could tell you (comfort over time, real hand tracking, real recognition).
6. **Fix with design notes, not code.** Tell your agent what to change in design terms, for example: "Move the step card 15 cm lower and next to the pan. Make the Next button twice as big. Re-run the tests." If a fix takes under a minute, like nudging a panel, do it yourself in the scene.
7. **Submit.** Record a video under 3 minutes of your Lens in the preview, public on YouTube. Make your repo public with your Lens Studio project and this `devpost/` folder. Details are on the hackathon site: https://learn-specs.devpost.com/resources
