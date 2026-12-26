# RustDesk Guard

Two small Windows programs (Windows 10 and 11, 64-bit):

| File | Where it goes |
| --- | --- |
| `RustDeskGuard-Manager.exe` | Your PC |
| `RustDeskGuard-Employee.exe` | Each employee's PC |

An alarm sounds on **both** PCs when:

- RustDesk is off, or no RustDesk session is open, for 5 seconds;
- RustDesk is connected, but the keyboard and mouse are not used for 15 seconds.

It stops by itself when the problem is fixed. You can change both times in **Settings**.

If the employee PC is switched off, loses its internet connection, or the program there is stopped, the alarm sounds on your PC after about 10 seconds.

## Set up

1. On your PC, open `RustDeskGuard-Manager.exe` and click **Add employee**. Copy the pairing code.
2. On the employee PC, open `RustDeskGuard-Employee.exe` (you can do this through RustDesk). Paste the code, choose a manager password, and click **Install**. Windows asks for administrator permission.
3. The timer appears on the employee's screen, and the employee shows as connected in your list.

The programs are not code-signed, so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**.

Keep the manager program open: your PC sounds the alarm only while it is running. **Settings** can open it when you sign in.

## Daily use

- **Pause** an employee before breaks, at the end of the day, and before you close your own RustDesk session. Otherwise the alarm sounds, because the session is gone. **Resume** when work starts.
- If you do not want to stay connected all day, open **Settings** and untick "Alarm whenever no RustDesk session is open". The alarm then sounds only when RustDesk itself is off.
- **Silence on this PC** quiets your side only, and only for the current problem.
- To pause or turn off monitoring on the employee PC, click **Options** on the timer and type the manager password. If turned off, it starts again with Windows.
- To uninstall, open **Installed apps** in Windows settings on the employee PC. The password is needed.

## What the employee can and cannot do

The timer has no close or minimize button, stays on top, and returns if it is closed by force. It can be dragged out of the way. While the alarm sounds, muted or turned-down speakers are turned back up.

Give the employee a **standard** Windows account, not an administrator account. An administrator can remove any program from a PC. No program can stop someone from unplugging the speakers or switching off the PC. In those cases, your own alarm still sounds.

Limits to know about:

- Any keyboard or mouse input counts as activity, including yours through RustDesk. Avoid moving the mouse on the employee's screen while checking on them.
- Any open RustDesk session counts as connected, not only yours.
- Reading or a phone call looks the same as not working. Fifteen seconds is short; consider a longer time.

## Privacy

The timer tells the employee what is monitored. The program reports the RustDesk connection, how long the keyboard and mouse have been unused, and the day's totals. It does not record keys, screens or files. Many countries require you to inform employees about monitoring, or to get their agreement, so check the rules that apply to you.

## Relay servers

The PCs find each other through two free public MQTT servers (`broker.emqx.io` and `broker.hivemq.com`), so no router setup is needed. Messages are encrypted with a key that only the two PCs have. The servers come with no guarantee of service; both must be unreachable before contact is lost. To use your own MQTT server, close the manager program, set `brokers` in `%APPDATA%\RustDeskGuard\manager.json`, for example `["ssl://mqtt.example.com:8883"]`, and then add the employees. Existing employees must be added and installed again.

## Development

```bash
go test ./...   # shared logic; runs on any system
./build.sh      # builds both programs into dist/
```

`e2e.ps1` tests the installed program against the real RustDesk. It runs in GitHub Actions and is meant for disposable machines only.
