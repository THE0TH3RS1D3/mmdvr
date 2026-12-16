# MMD VR Walker

First-person MMD in VR (WebXR → OpenXR on Quest 3). Walk with the joystick, crouch, jump, turn, and look through a model's eyes.

Built from what MMD Studio does at its core: open PMX/PMD, VMD, VPD, zips and folders (Shift-JIS names handled), skeleton + IK + grants, morphs, rigid-body physics, audio synced to the motion.

## Run it
1. `python serve.py`  (needs only Python 3)
2. Pick one:
   - **Quest Link / Air Link + Chrome or Edge on the PC** → open `http://localhost:8000`, press *Enter VR*. Uses your PC GPU; best for heavy models.
   - **Standalone Quest 3** → enable developer mode, connect USB, run `adb reverse tcp:8000 tcp:8000`, open `http://localhost:8000` in the Quest Browser.
   - **Standalone Quest 3 over Wi-Fi** → `python serve.py --https` (needs openssl), open the printed https address, accept the certificate warning.
3. Drop a model (best: one `.zip` with textures, optionally a `.vmd` dance and audio), press *Enter VR*.

## Cast
Drop models and VMDs, then build the cast in the panel. Each row is a model with a role. Changes apply live: adding a row, swapping its model, changing role/dance/pose, hiding (👁) or removing (×) a row updates the scene immediately without resetting the others ("Reload all" rebuilds everything):
- **Player** – the character you become in Avatar mode (switch in VR with left grip + X).
- **NPC** – autonomous: gets its **own** dance (VMD) if you pick one, wanders the stage if ticked, otherwise stands relaxed. A dance can be given to just one character.
- **Stage / prop** – static and **walkable** (floor is baked from its geometry); movable and resizable in the editor.

## Modes (B cycles; the menu also selects)
- **Immersive viewer** – walk on the stage floor (steps, platforms, gravity, jump, crouch).
- **Spectator** – Minecraft-style noclip flight: left stick moves along your gaze, right stick up/down ascends/descends, left grip = x4 speed.
- **Avatar** – you are the Player character: body follows you, procedural walk and squat, controllers drive the arms (two-bone IK), head hidden.
- **Character eye POV** – the camera rides the Player character's eyes while it dances (smoothed, optional yaw follow, comfort vignette).
- **Editor** – fly like Spectator, all dances freeze. **Grip** grabs a character / stage / prop (move + turn; both hands = resize). **Trigger** grabs a blue point on an arm or leg and moves it: end points (wrist/ankle) use two-bone IK, mid points (elbow/knee) re-aim the upper limb. Poses stay until a dance plays again. Resized characters lose physics.
- **Camera path** – click a VMD in the *Camera paths* list. The camera follows that VMD's camera track in sync with the dances/audio; your head position is ignored and head turns are reduced to small looks. Any face button (A/B/X/Y) leaves it. (In VR you can re-enter the last path with left grip + A.)

## In-VR menu
**Left grip + left stick click** opens / closes a floating panel in front of you. Point with either controller and pull the trigger. Tabs:
- **Mode** – switch mode, back to start, recalibrate height.
- **Cast** – per character: *Be this* (become the Player), *Dance* (cycles through the loaded VMDs, per character, applied live), *Wander* and *Hide/Show*. Stages are listed too and can be hidden (a hidden stage is no longer walkable).
- **Camera** – start a camera path from any loaded VMD.
- **Play** – play/pause, restart, loop, hide own head, sprint, crouch.
- **Settings** – turning, scale, vignette, walk/fly speed, size tweak, POV smoothing.
While the menu is open, movement and editor grabbing are paused. Files still have to be added on the page before entering VR (a headset has no file picker inside a session).

## Controls (Quest Touch)
Left stick move · left click sprint · right stick turn · right stick up/down fly or (back) crouch · right click crouch · A jump · B next mode · X play/pause · Y restart · L-grip+X next player · L-grip+A camera path · L-grip+Y recalibrate · L-grip+B back to start.
Desktop preview: WASD, Q/E, drag, arrows (fly), C, Space, M, P, R, F, N, G.

## Notes
- VMD camera FOV is ignored in VR (the headset sets it). Models, VMDs and audio have to be added on the page before entering VR; everything else can be changed in the in-VR menu.
- three.js r170 + MMDLoader are vendored in `lib/`. `mmdparser.module.js` is patched to read UTF-8 PMX text (stock three reads UTF-16 only).


## Editor extras

- **Undo / redo**: every finished grab, resize, move or limb drag is recorded (120 steps). Controller: **A = undo**, **L grip + A = redo** in Editor mode; also the menu's **Edit** tab; desktop **Z / Y**.
- **Advanced limb handles** (off by default): menu → **Edit** → *Advanced limb handles*, or the checkbox in the panel. Adds
  - elbow / knee **swivel** (the hand or foot stays planted while the joint moves),
  - hand / foot **twist** (the wrist follows the controller's rotation while you drag it),
  - green **head** handle (look toward the controller), purple **torso** handle (lean / twist), pink **hips** handle (move the body),
  - **Mirror**: the opposite limb copies the move, mirrored through the body's centre line.
- Haptic pulses when a handle is touched or grabbed and on undo / redo.

## Loading models inside VR

- **Library tab** in the in-VR menu:
  - *Loaded files* lists everything already imported (from the flat panel) and adds it to the cast as a character or stage with one click.
  - *Online* lists a library manifest (`library.json` next to `index.html`, or any URL set in the panel / `?lib=https://...` ) and downloads the item when you click it. Models and stages are added to the cast right away; motions go to the Dance buttons; audio becomes the soundtrack.
- Manifest format: see `library.example.json`. Types: `model`, `stage`, `motion`, `audio`, `pose`. URLs are relative to the manifest. Models should be a `.zip` with the PMX and its textures. A remote host needs CORS (GitHub Pages and Cloudflare R2 with a CORS rule both work).
- The browser cannot open its file picker from inside an immersive session, so local files still have to be imported on the flat panel before putting the headset on.

## Passthrough (mixed reality)

- **Enter passthrough** (next to Enter VR; Quest 3 Browser): your room is visible behind the cast. The ground, sky and fog are removed and the cast is shown at real size, 1.6 m in front of you.
- Stages are hidden by default in passthrough, so a stage floor does not cover your room and you walk on your real floor. Show them with *Stage in passthrough* (menu → Mode, or the panel).
- Characters, editor, undo, library and the menu all work the same as in VR. Switching between VR and passthrough needs a new session (leave and re-enter).
