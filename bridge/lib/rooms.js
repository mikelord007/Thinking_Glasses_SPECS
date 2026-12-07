// The newest captures the wearer sent from the glasses (an instruction's pictures
// and measurements), kept in memory for the MCP tool `get_room_context`. They are
// recorded whatever became of the instruction, so a session that could not be
// reached (an idle Claude, a handoff) can still fetch them.
const KEEP = 5;

class RoomContexts {
  constructor({ keep = KEEP } = {}) {
    this.keep = keep;
    this.items = []; // newest last: {id, text, at, images: [{kind, data, width, height}], context, state, detail}
  }

  /** `capture`: lib/capture's checkCapture result (ok). Ignored when it carries nothing. */
  add(id, text, capture, at = Date.now()) {
    if (!capture || (!capture.images.length && !capture.context)) return;
    this.items = this.items.filter((r) => r.id !== id);
    this.items.push({ id, text, at, images: capture.images, context: capture.context, state: "", detail: "" });
    while (this.items.length > this.keep) this.items.shift();
  }

  /** What became of the instruction it came with (instruction_status). */
  status(id, state, detail) {
    const r = this.items.find((x) => x.id === id);
    if (r) Object.assign(r, { state: state || "", detail: detail || "" });
  }

  /** The newest, or the one with this id; null when there is none. */
  get(id) {
    if (id === undefined || id === null || id === "") return this.items[this.items.length - 1] || null;
    return this.items.find((r) => r.id === String(id)) || null;
  }

  /** Newest first. */
  list() {
    return this.items.slice().reverse();
  }
}

module.exports = { RoomContexts };
