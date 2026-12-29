# Deployment

## On your own computer

Follow the [README](../README.md#install). This is what Baobab Studio is made for.

**Update:** `git pull && npm install && npm run build`, then start it again. The database upgrades itself. Copy the data folder first if you want a way back.

**Back up:** stop the program and copy `~/.baobab-studio`. It holds the settings, conversations, encrypted keys and the trash folder. Your projects are separate folders.

## Installers

An installer holds everything, Node.js and npm included. Git is still needed for source control, and on Linux bubblewrap for the [sandbox](SECURITY.md#the-sandbox). The program starts from an icon and opens in the person's own browser. Clicking the icon again opens the page again. Closing the page leaves it running; **Settings → General → Quit** stops it.

| System | File |
|---|---|
| Windows 10 or 11, 64-bit | `BaobabStudio-…-windows-x64.exe`. Installs for one person, without administrator rights |
| macOS 12 or newer | `BaobabStudio-…-macos-x64.dmg` (Intel) or `-arm64.dmg` (Apple silicon). Drag it to Applications |
| Debian, Ubuntu and relatives | `baobab-studio_…_amd64.deb`: `sudo apt install ./baobab-studio_…_amd64.deb` |
| Other Linux, glibc 2.28 or newer | `baobab-studio-…-linux-x64.tar.xz`: unpack it and run `baobab-studio/baobab-studio` |

**Make them:** `npm ci && npm run build && node scripts/package.mjs`, on the system they are for. Windows needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). The *Installers* workflow on GitHub makes them all, installs each one and uses it (`scripts/try-installed.mjs`). They are kept with that run. Nothing is published by itself.

**They are not signed.** Windows shows "Windows protected your PC": choose **More info → Run anyway**. macOS refuses the first time: open **System Settings → Privacy & Security** and choose **Open Anyway**. To end these warnings, the owner needs a code signing certificate for Windows and an Apple Developer account. Until then, compare a download with its `.sha256` file, and only take it from someone you trust.

**Update:** install the new version over the old one. There are no automatic updates. **Remove:** as any other program. Projects and `~/.baobab-studio` stay.

**Settings** from [.env.example](../.env.example) go in `~/.baobab-studio/.env`. When something goes wrong, look in `baobab.log` in the same folder.

## On a server, for one person

Baobab Studio has one user and no accounts. Anyone with the link has a terminal on that machine. Do not share one installation between people, and do not run it on a machine that also holds production systems.

The safest way is an SSH tunnel, with no other setup:

```sh
ssh -L 4870:localhost:4870 -L 4871:localhost:4871 you@server
```

Then open the link on your own computer.

To use a web address instead, run it under its own unprivileged account and put an HTTPS proxy in front:

```sh
BAOBAB_ALLOWED_HOSTS=studio.example.com npm start
```

```nginx
server {
  listen 443 ssl;
  server_name studio.example.com;
  # ssl_certificate and ssl_certificate_key …
  client_max_body_size 12m;
  location / {
    proxy_pass http://127.0.0.1:4870;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 1d;
  }
}
```

The website preview needs a second entry: the same `server_name` on port 4871 with HTTPS, passed to `127.0.0.1:4871`.

Behind a proxy all failed sign-ins count as one address, so add a second lock there, such as a VPN or the proxy's own sign-in. This proxy setup is written from the program's requirements and has not been tested on a live server.

A minimal systemd unit:

```ini
[Service]
User=baobab
WorkingDirectory=/opt/baobab
ExecStart=/usr/bin/npm start
Restart=on-failure
[Install]
WantedBy=multi-user.target
```

The sign-in link is in the log: `journalctl -u baobab`.

## Deploying the apps you build

There is no deploy button, because no deployment service is integrated. You can use any service's own command in the terminal. Grandpa can run it too, and it always asks you first.
