# Deployment

## On your own computer

Follow the [README](../README.md#install). This is what Baobab Studio is made for.

**Update:** `git pull && npm install && npm run build`, then start it again. The database upgrades itself. Copy the data folder first if you want a way back.

**Back up:** stop the program and copy `~/.baobab-studio`. It holds the settings, conversations, encrypted keys and the trash folder. Your projects are separate folders.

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
