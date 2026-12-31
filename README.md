# Agent Office

A 3D office where the characters are real AI agents: Claude, OpenAI, Kimi, or a
model running on your own computer. Four managers sit in the
boardroom and up to six desk agents work in the room behind the glass. Brief
them, hire them, whack them so they think harder, knock them out to stop them.
The bat, hammer and gun hang in a weapons room of their own.

## Try it with pretend agents

You need Node.js 20.19 or newer. It is made for Mac, Windows and Linux; so far it
has been run on Mac and Linux, not yet on Windows.

    npm install
    npm run demo

Open the link it prints. The agents act out their work and cost nothing.

## Run it with real agents

On a Mac, one command in Terminal does all of this, signs you in, and puts a
"Start Office" icon on your Desktop. Without a project it makes a practice one:

    bash scripts/setup-mac.sh [/path/to/your/project]

Otherwise, by hand:

You need git (on Windows, [Git for Windows](https://git-scm.com/downloads/win)), and a project that is a git repository with at least one commit.
Sign in to Claude Code on this computer first (run `claude`, then `/login`).

    npm start -- --project /path/to/your/project

Usage counts towards your Claude plan. If `ANTHROPIC_API_KEY` is set in your
terminal, that key is charged instead.

Open the exact link it prints. It holds a key that stops other programs from
giving orders, and it changes every time. Press Ctrl+C in the terminal to save
everyone and close the office.

## Choosing who works for you

Press E at an empty desk to hire. Pick a model there, and how hard it should think.
The monitor (M) sets which model the managers hire; the managers
themselves start on Claude. You can change anyone's model in their chat while they aren't working.

| | What you need | What it costs |
| --- | --- | --- |
| Claude | Your Claude Code sign-in | Counts towards your plan |
| ChatGPT plan | Press **Continue with ChatGPT** and sign in | Counts towards your [ChatGPT usage](https://chatgpt.com/settings/usage) |
| Kimi membership | A membership key from the [Kimi Code Console](https://www.kimi.ai/code/console) | Counts towards your membership |
| OpenAI key | An [API key](https://platform.openai.com/api-keys) | Billed by OpenAI per token |
| Kimi key | An [API key](https://platform.kimi.ai/console/api-keys) | Billed by Moonshot per token |
| This computer | [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) running, with a model that can use tools | Free |

- A plan and a key can both be connected. An agent stays on the one you hired it with: when a plan runs
  out the agent stops and says so, and never moves to a paid key.
- On a plan, the dollars shown are an estimate at API prices. They only count towards the office's own
  daily limits.
- OpenAI allows plan use in open-source apps that run on your own computer. The sign-in happens on their
  page. **Sign out of ChatGPT** is in the monitor (M).
- Kimi has no sign-in for other apps and lets only some of them use a membership. Claude Code is one, so
  these agents run through it, with [Kimi's own settings](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html).
  Your Claude sign-in isn't sent to Kimi.
- Paste a key only into the office's own hiring screen. It is checked, then kept in
  `~/.agent-office/keys.json`, which only you can read. It is never sent back to the page. The ChatGPT
  sign-in is kept in the same file.
- Files an agent opens are sent to the company whose model it runs on. Local models send nothing out.
- Prices shown are from 31 December 2026 and kept in `src/core/models.js`. Your bill is what counts.
- Local models get 32,768 tokens of context in Ollama. Set `OFFICE_LOCAL_CONTEXT` to change it;
  more needs more memory. In LM Studio, load the model with at least 16,000.
- OpenAI, Kimi and local agents have been tested against stand-in servers, not yet with real accounts.

## Controls

| Key | What it does |
| --- | --- |
| W A S D, Shift | Walk, run |
| Mouse | Look. Click to capture the mouse, Esc to free it. Dragging works too |
| E | Talk to someone, hire at an empty desk, take or put back a thing, use a machine or light switch, or open the wall monitor |
| G | Put down what you hold, or hang a weapon back at its place on the rack |
| Click or F | Use the weapon, or throw what you hold |
| R | Revive someone on the floor |
| T | Hold while you speak to the person you're looking at. On a call: cut in |
| C | Call the person you're looking at, or hang up |
| X | On a call: mute or unmute |
| V | First or third person |
| N | Sound on or off |
| M | Monitor: everyone, what they cost, and the limits |

## Things to pick up

Take any book off a shelf and throw it at someone. Mugs, glasses, vases, plants, cushions
and apples work too, and the breakable ones break. Being hit makes an agent grumble, but
doesn't change their work or cost anything. The coffee machine, water cooler, printer and
light switches work, and the training dummy in the weapons room can take a beating.

## The weapons room

Go through the door under the WEAPONS sign in the boardroom's right wall. Walk up
to the bat, hammer or gun, press E, and carry it out with you. You carry one at a
time; taking another puts the first one down.

## Talking out loud

Use Chrome or Safari and allow the microphone when asked.

- **Call:** press C at someone, or Call in their chat. Speak normally; a short pause
  sends what you said, and they answer out loud. You can walk around meanwhile. Say
  "goodbye" or press C to hang up. A call also ends after five quiet minutes.
- **Hold T** for a single message.
- **Speak**, in the chat, writes what you say into the box so you can check it first.

The microphone is off while they talk, so press T to cut in. Allowing a command always
takes a click, never your voice. On a call every sentence is a message to a real agent,
so background talk costs money: mute when you're not talking to them.

The browser turns speech into text. Chrome sends the audio to Google for that. Replies
are read by your computer's own voices where it has them. "Voices on" turns off reading
replies aloud when you're not on a call.

## The rules

- **Bat:** one agent. Each of the first two whacks raises their thinking level
  one step for five minutes, and moves Haiku up to Sonnet. The third knocks them out.
- **Hammer:** knocks out everyone in the ring. **Gun:** knocks out one agent from across the room.
- **Knocked out** means stopped at once. Reviving picks up the same conversation.
- If a manager goes down, their team stops until you revive them or give the team a new boss.
- **Limits:** $2 per agent and $10 for the office each day, changeable on the monitor.

## Where the work goes

Each desk agent works in its own copy of the project (a git worktree). A manager
reviews and merges their team's work; you merge for agents who report to you.
Everything lands on a branch called `office/merged`. The office never changes
the branch you have checked out. When you like the result:

    git merge office/merged

Conversations and settings are kept in `~/.agent-office`.

## Good to know

- Agents edit files in their own copy freely, but ask you before running a command.
  Claude agents can also ask to reach outside their copy; the others can't. A command you allow runs on your computer
  with your permissions, so read it first.
- The project's `CLAUDE.md` is passed on. Its Claude settings, hooks and MCP servers are not loaded.
- Costs are estimates, reported when an agent finishes a step.
  Money is set aside before each one starts, but a last step can still go a little over.

## Code

- `src/core` the rules, shared by the server and the demo
- `server` real agents, git copies, saving
- `src/client` the 3D office
- `npm test` runs the tests; `npm run demo:file` packs the demo into a folder
- `art` how the rooms and people were made, and credits

## Licence

[MIT](LICENSE). The people come from MakeHuman and its community under CC0; see `art/README.md`.
