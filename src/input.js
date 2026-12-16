// Unified input: Quest Touch controllers (WebXR gamepads) and keyboard/mouse for desktop preview.
//
// Quest 3 mapping
//   Left stick ........ move                                   Left stick click ... sprint on/off
//   Left grip + left stick click ... open / close the in-VR menu (point + trigger)
//   Right stick X ..... turn (snap or smooth)                  Right stick Y ...... fly up/down | crouch (walk)
//   Right stick click . crouch toggle                          A .................. jump | fly up
//   B ................. next mode                              X / Y .............. play-pause / restart dance
//   Left grip + X ..... next player character                  Left grip + A ...... camera path on/off
//   Left grip + Y ..... recalibrate height                     Left grip + B ...... back to start
//   Editor: grip = grab object (both hands = resize), trigger = grab arm/leg point
//   Camera path: any face button leaves it
const DEAD = 0.15;

function stick(x, y) {
  const m = Math.hypot(x, y);
  if (m < DEAD) return [0, 0];
  const s = (m - DEAD) / (1 - DEAD) / m;
  return [x * s, y * s];
}

const blankHand = () => ({ present: false, grip: false, trigger: false, gripDown: false, gripUp: false, triggerDown: false, triggerUp: false });

export class Input {
  constructor(renderer, canvas) {
    this.renderer = renderer;
    this.canvas = canvas;
    this.keys = new Set();
    this.prev = {};
    this.edges = new Set();
    this.look = { dx: 0, dy: 0 };
    this.snapArmed = true;
    this.leftGripNow = false;
    this.fakeHands = null; // tests: { left: {...}, right: {...} }
    window.addEventListener('keydown', (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
      if (!this.keys.has(e.code)) this._keyEdge(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    let drag = false;
    canvas.addEventListener('pointerdown', (e) => { drag = true; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointerup', () => { drag = false; });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.look.dx += e.movementX;
      this.look.dy += e.movementY;
    });
  }

  /** Controller vibration (no-op without a session / actuator). */
  haptic(side, strength = 0.4, ms = 30) {
    try {
      const session = this.renderer.xr.isPresenting ? this.renderer.xr.getSession() : null;
      if (!session) return;
      for (const src of session.inputSources) {
        if (src.handedness !== side || !src.gamepad) continue;
        const act = (src.gamepad.hapticActuators && src.gamepad.hapticActuators[0]) || src.gamepad.vibrationActuator;
        if (act && act.pulse) act.pulse(strength, ms);
        else if (act && act.playEffect) act.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength });
      }
    } catch { /* haptics are optional */ }
  }

  _keyEdge(code) {
    const map = {
      Space: 'jump', KeyM: 'mode', KeyP: 'play', KeyR: 'restart', KeyV: 'crouchToggle', KeyH: 'recalibrate',
      KeyT: 'respawn', KeyF: 'sprint', KeyN: 'cyclePlayer', KeyG: 'camToggle', KeyU: 'menu', KeyZ: 'undo', KeyY: 'redo',
    };
    if (map[code]) { this.edges.add(map[code]); this.edges.add('anyFace'); }
  }

  /** Returns the state for this frame. Edge events are consumed. */
  poll(snap) {
    const st = {
      moveX: 0, moveY: 0, turn: 0, vert: 0, crouchHold: false, sprint: false, sprintHeld: false, fast: false,
      lookDX: this.look.dx, lookDY: this.look.dy, xr: false,
      hands: { left: blankHand(), right: blankHand() },
    };
    this.look.dx = 0; this.look.dy = 0;
    const k = this.keys;
    st.moveX = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    st.moveY = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    st.turn = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
    st.vert = (k.has('ArrowUp') ? 1 : 0) - (k.has('ArrowDown') ? 1 : 0);
    st.crouchHold = k.has('KeyC') || k.has('ControlLeft');
    st.sprintHeld = k.has('ShiftLeft');
    st.fast = st.sprintHeld;
    if (snap && st.turn) {
      if (!this.keyTurnLatch) this.keyTurnLatch = true; else st.turn = 0;
    } else this.keyTurnLatch = false;

    const session = this.renderer.xr.isPresenting ? this.renderer.xr.getSession() : null;
    if (session) {
      st.xr = true;
      const lg = this.leftGripNow;
      let leftGrip = false;
      for (const src of session.inputSources) {
        const gp = src.gamepad;
        if (!gp) continue;
        const h = src.handedness;
        if (h !== 'left' && h !== 'right') continue;
        const ax = gp.axes;
        const sx = ax.length >= 4 ? ax[2] : ax[0];
        const sy = ax.length >= 4 ? ax[3] : ax[1];
        const btn = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
        const pv = this.prev[h] || (this.prev[h] = {});
        const down = (i) => { const now = btn(i); const d = now && !pv[i]; pv[i] = now; return d; };
        const hand = st.hands[h];
        hand.present = true;
        hand.trigger = btn(0); hand.grip = btn(1);
        const tPrev = pv.t || false, gPrev = pv.g || false;
        hand.triggerDown = hand.trigger && !tPrev; hand.triggerUp = !hand.trigger && tPrev;
        hand.gripDown = hand.grip && !gPrev; hand.gripUp = !hand.grip && gPrev;
        pv.t = hand.trigger; pv.g = hand.grip;
        if (h === 'left') {
          const [x, y] = stick(sx, sy);
          st.moveX = x; st.moveY = -y;
          leftGrip = hand.grip;
          st.fast = st.fast || hand.grip;
          if (down(3)) this.edges.add(lg ? 'menu' : 'sprint');
          if (down(4)) { this.edges.add(lg ? 'cyclePlayer' : 'play'); this.edges.add('anyFace'); }
          if (down(5)) { this.edges.add(lg ? 'recalibrate' : 'restart'); this.edges.add('anyFace'); }
        } else {
          const [x, y] = stick(sx, sy);
          if (snap) {
            if (this.snapArmed && Math.abs(x) > 0.7) { st.turn = Math.sign(x); this.snapArmed = false; }
            else if (Math.abs(x) < 0.3) this.snapArmed = true;
          } else st.turn = x;
          st.vert = -y;
          st.crouchHold = st.crouchHold || y > 0.65;
          if (down(3)) this.edges.add('crouchToggle');
          if (down(4)) { this.edges.add(lg ? 'camToggle' : 'jump'); this.edges.add('anyFace'); }
          if (down(5)) { this.edges.add(lg ? 'respawn' : 'mode'); this.edges.add('anyFace'); }
        }
      }
      this.leftGripNow = leftGrip;
    }
    if (this.fakeHands) {
      for (const h of ['left', 'right']) if (this.fakeHands[h]) Object.assign(st.hands[h], this.fakeHands[h]);
    }
    st.sprint = st.sprintHeld;
    st.edges = new Set(this.edges);
    this.edges.clear();
    return st;
  }
}
