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

Everything is typed on your PC. Keep both programs in one folder there.

1. Open `RustDeskGuard-Manager.exe` and click **Add employee**. Type the employee's name and a manager password.
2. Click **Save setup file**. This makes one file for that employee, for example `RustDeskGuard-Setup-Ali.exe`. The code and the password are already inside.
3. Send the file to the employee's PC, for example with RustDesk file transfer.
4. Open it there through RustDesk, click **Install**, then click **Yes** when Windows asks for permission. The timer appears on the employee's screen, and the employee shows as connected in your list.
5. Delete the setup file from both PCs. It contains the key for that PC. Use it on one PC only; add each employee separately.

If `RustDeskGuard-Employee.exe` is already on the employee's PC, you can click **Copy code instead** and paste the code there.

The programs are not code-signed, so Windows may show "Windows protected your PC". Click **More info**, then **Run anyway**.

### If you cannot click Yes through RustDesk

Windows blocks RustDesk from its permission prompt when RustDesk is only *running* on the employee's PC and not *installed*. Do one of these:

- Install RustDesk on the employee's PC (RustDesk shows an **Install** button in its window).
- In your RustDesk session, open the **Control actions** menu (lightning icon), choose **Request Elevation**, and send the user name and password of an administrator account on the employee's PC. If you do not have one, choose to ask the remote user, who then clicks Yes once.
- Ask the employee to open the file, click Install and click Yes. They need no code or manager password.

If the employee has a standard Windows account, the prompt asks for an administrator's user name and password instead of Yes. You can type these through RustDesk when it is installed there.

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
