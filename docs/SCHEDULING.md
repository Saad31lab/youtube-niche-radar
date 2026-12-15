# Running Niche Radar every day

`research/auto.mjs` runs one or more niches one after the other and is safe to start from a scheduler:

- it does nothing when a research run is already going;
- if ixBrowser is closed, it opens the app and waits up to 5 minutes for it; if ixBrowser is logged out, it stops (it never logs in);
- it writes `research/data/<niche>/auto.json` and `auto.log`, and on macOS shows a notification when a run ends.

Check what it would do without starting anything:

```bash
node research/auto.mjs example --check
```

For a scheduled run to work, three things must be true at the scheduled time: the computer is awake, the ixBrowser app is logged in, and the ixBrowser window can be shown.

## macOS (launchd)

1. Copy the template and edit it:

   ```bash
   cp scripts/com.nicheradar.daily.plist ~/Library/LaunchAgents/
   ```

   In the copy, replace `/PATH/TO/youtube-niche-radar` (twice) with the folder you cloned, replace `example` with your niche key (add more `<string>` lines for more niches), and check the node path with `which node`.

2. Load it:

   ```bash
   launchctl load ~/Library/LaunchAgents/com.nicheradar.daily.plist
   ```

The template runs at 09:00 and 21:00 and wraps the run in `caffeinate -i`, so the Mac does not fall asleep in the middle of a run. It cannot wake a sleeping Mac. If your Mac sleeps at the scheduled time, launchd starts the job when it wakes up. To wake it on time, schedule a wake in System Settings or with `sudo pmset repeat wakeorpoweron MTWRFSU 08:55:00`.

To stop the schedule:

```bash
launchctl unload ~/Library/LaunchAgents/com.nicheradar.daily.plist
```

## Windows (Task Scheduler)

Create a basic task that starts `node` with the arguments `research\auto.mjs example` and "Start in" set to the folder you cloned. In the task's Conditions tab, tick "Wake the computer to run this task". There is no desktop notification on Windows; read `research\data\<niche>\auto.log` for the result.
