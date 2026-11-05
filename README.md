<p align="center">
  <h1 align="center">🚀 auto-cicd-cli</h1>
  <p align="center">
    <strong>Automate  GitHub authentication, webhook setup, and CI/CD pipeline management from your terminal.</strong>
  </p>
  <p align="center">
    <a href="https://www.npmjs.com/package/auto-cicd-cli"><img src="https://img.shields.io/npm/v/auto-cicd-cli?style=flat-square&color=cb3837" alt="npm version"></a>
    <a href="https://www.npmjs.com/package/auto-cicd-cli"><img src="https://img.shields.io/npm/dm/auto-cicd-cli?style=flat-square&color=blue" alt="npm downloads"></a>
    <a href="https://github.com/YashDevani-source/AirLock/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/auto-cicd-cli?style=flat-square" alt="license"></a>
    <img src="https://img.shields.io/node/v/auto-cicd-cli?style=flat-square&color=339933" alt="node version">
  </p>
</p>

---

## What does it do?

`auto-cicd-cli` sets up automatic deployments for your project:

1. You log in to GitHub and pick a repository.
2. The CLI creates the GitHub webhook for you.
3. You run the receiver on your VPS.
4. Every time you push to your deploy branch (e.g. `main`), your VPS runs your deploy script.

No YAML files, no CI service, no copy-pasting tokens.

---

## Table of Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [VPS Setup Guide (step by step)](#vps-setup-guide-step-by-step)
- [Commands Reference](#commands-reference)
- [Writing a Deploy Script](#writing-a-deploy-script)
- [Changing Settings Later](#changing-settings-later)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)


---

## Requirements

- **Node.js 20** or newer
- A **Linux VPS** with a public IP or a domain
- A **GitHub repository** where you are an admin

---

## Installation

```bash
npm install -g auto-cicd-cli
```

Check that it works:

```bash
auto-cicd-cli --version
auto-cicd-cli --help
```

---

## Quick Start

Run these **on your VPS**:

```bash
npm install -g auto-cicd-cli                                    # 1. install
auto-cicd-cli setup                                             # 2. log in, pick repo, create webhook
auto-cicd-cli config set-deploy --cwd /srv/app -- ./deploy.sh   # 3. choose what runs on each push
auto-cicd-cli serve                                             # 4. start listening for pushes
```

Push to `main` and watch your deploy run. 🎉

New to servers? Follow the full guide below.

---

## VPS Setup Guide (step by step)

> 💡 **Do every step on your VPS**, logged in as the same user the whole time. Logging in to GitHub over SSH works fine: you just open a link in your laptop's browser.

The examples use these values. Replace them with your own:

| Example | Meaning |
|---------|---------|
| `203.0.113.10` | Your VPS public IP |
| `3000` | Port for receiving GitHub events |
| `/github-webhook` | Webhook path |
| `/srv/app` | Folder where your app lives |
| `deploy` | Linux user that runs everything |
| `main` | Branch that triggers a deploy |

---

### Step 1: Install Node.js and Git

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git
node -v    # should show v20 or higher
```

---

### Step 2: Create a deploy user (recommended)

Don't run deployments as `root`. Create a separate user that owns your app folder:

```bash
sudo adduser --disabled-password --gecos "" deploy
sudo mkdir -p /srv/app
sudo chown deploy:deploy /srv/app
```

Switch to that user for the next steps:

```bash
sudo -iu deploy
```

---

### Step 3: Install auto-cicd-cli

```bash
sudo npm install -g auto-cicd-cli
auto-cicd-cli --version
```

---

### Step 4: Clone your app

**Public repo:**

```bash
git clone https://github.com/OWNER/REPO.git /srv/app
```

**Private repo:** create a deploy key so the VPS can pull your code:

```bash
ssh-keygen -t ed25519 -C "deploy@vps" -f ~/.ssh/id_ed25519 -N ""
cat ~/.ssh/id_ed25519.pub
```

Copy the output, then on GitHub go to your repo → **Settings → Deploy keys → Add deploy key**, paste it and save. Then clone:

```bash
git clone git@github.com:OWNER/REPO.git /srv/app
```

> ✅ Make sure your app builds and runs by hand once before automating it.

---

### Step 5: Open the port

GitHub needs to reach your VPS on port `3000`:

```bash
sudo ufw allow 3000/tcp
```

If your hosting provider (AWS, DigitalOcean, Hetzner, …) has its own firewall or security group, open port `3000` there too.

---

### Step 6: Run the setup wizard

First, generate a secret. This keeps strangers from triggering your deploys:

```bash
openssl rand -hex 32
```

Copy the output, then run:

```bash
auto-cicd-cli setup
```

Answer the questions like this:

| Question | Your answer |
|----------|-------------|
| GitHub login | Open **https://github.com/login/device**, type the code shown in the terminal, and approve. |
| Select a repository | Pick your repo, or choose **Manually enter** and type `owner/repo`. |
| VPS public IP or domain | `203.0.113.10` |
| Protocol | **HTTP** (choose HTTPS only if you set up [Step 10](#step-10-optional-https-with-a-domain)) |
| Custom port | `3000` |
| Webhook route | `/github-webhook` |
| Configure a secret? | **Yes**, then paste the secret you generated. |

When it finishes, you'll see:

```
✓ Webhook Setup Complete!

Webhook URL:
  http://203.0.113.10:3000/github-webhook
```

Your deploy branch is `main` by default. To use a different one:

```bash
auto-cicd-cli config set-branch production
```

---

### Step 7: Create a deploy script

This script runs every time you push. Create it:

```bash
nano /srv/app/deploy.sh
```

Example for a Node.js app using `pm2`:

```bash
#!/usr/bin/env bash
set -euo pipefail

git pull --ff-only
npm ci
npm run build
pm2 restart my-app
```

Make it executable and save it as your deploy command:

```bash
chmod +x /srv/app/deploy.sh
auto-cicd-cli config set-deploy --cwd /srv/app -- ./deploy.sh
```

More examples: [Writing a Deploy Script](#writing-a-deploy-script).

---

### Step 8: Test it

Start the receiver:

```bash
auto-cicd-cli serve
```

You should see:

```
🚀 Starting webhook server

   route:  /github-webhook
   port:   3000
   branch: main (push here runs the deploy command)
   deploy: ./deploy.sh
   secret: configured

Webhook server listening on http://0.0.0.0:3000/github-webhook
Waiting for GitHub events... (Ctrl+C to stop)
```

Now push a commit to `main`. Within a few seconds you'll see:

```
>>> Push to 'main' detected
>>> Deploy started: 4f2a9c1 on 'main'
[deploy] Already up to date.
[deploy] ...
<<< Deploy succeeded (exit 0, 8.4s)
```

🎉 It works! Press **Ctrl+C** to stop, then continue to Step 9 so it keeps running on its own.

---

### Step 9: Keep it running 24/7

Run it as a system service so it survives logouts and reboots.

Find where the CLI is installed:

```bash
which auto-cicd-cli     # e.g. /usr/bin/auto-cicd-cli
```

Create a service file:

```bash
sudo nano /etc/systemd/system/auto-cicd.service
```

Paste this (change `User`, `WorkingDirectory` and the path in `ExecStart` if yours differ):

```ini
[Unit]
Description=auto-cicd-cli webhook receiver
After=network-online.target
Wants=network-online.target

[Service]
User=deploy
WorkingDirectory=/srv/app
ExecStart=/usr/bin/auto-cicd-cli serve -p 3000
Restart=on-failure
RestartSec=5
TimeoutStopSec=660

[Install]
WantedBy=multi-user.target
```

> ⚠️ `User=` must be the **same user** who ran `auto-cicd-cli setup`, or the service won't find your settings.

Start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now auto-cicd
```

Useful service commands:

```bash
sudo systemctl status auto-cicd     # is it running?
journalctl -u auto-cicd -f          # live logs, including deploy output
sudo systemctl restart auto-cicd    # restart after changing settings
sudo systemctl stop auto-cicd       # stop it
```

<details>
<summary><b>Prefer pm2 instead?</b></summary>

```bash
pm2 start "auto-cicd-cli serve -p 3000" --name webhook-server --kill-timeout 660000
pm2 save
pm2 startup        # run the command it prints, so it starts on boot
pm2 logs webhook-server
```

</details>

---

### Step 10 (optional): HTTPS with a domain

Use this if you want `https://hooks.example.com/github-webhook` instead of an IP and port.

1. Point your domain to the VPS, and open ports 80 and 443:

   ```bash
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   ```

2. Install Nginx and Certbot:

   ```bash
   sudo apt-get install -y nginx certbot python3-certbot-nginx
   ```

3. Create `/etc/nginx/sites-available/auto-cicd`:

   ```nginx
   server {
       server_name hooks.example.com;

       location /github-webhook {
           proxy_pass http://127.0.0.1:3000;
           proxy_set_header Host $host;
           client_max_body_size 5m;
       }
   }
   ```

4. Enable it and get a free certificate:

   ```bash
   sudo ln -s /etc/nginx/sites-available/auto-cicd /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d hooks.example.com
   ```

5. Update the webhook:

   ```bash
   auto-cicd-cli webhook create
   ```

   Answer: protocol **HTTPS**, host `hooks.example.com`, port **empty**, route `/github-webhook`, enter your secret again, and choose **Update** when asked about the existing webhook.

6. Keep `-p 3000` in your service's `ExecStart`, then restart it:

   ```bash
   sudo systemctl restart auto-cicd
   ```

You can now close port 3000: `sudo ufw delete allow 3000/tcp`.

---

## Commands Reference

| Command | What it does |
|---------|--------------|
| `auto-cicd-cli setup` | Full guided setup: login, repo, server settings, webhook |
| `auto-cicd-cli login` | Log in to GitHub |
| `auto-cicd-cli logout` | Log out and remove saved GitHub login |
| `auto-cicd-cli status` | Show your current settings and webhook status |
| `auto-cicd-cli webhook create` | Create or update the GitHub webhook |
| `auto-cicd-cli serve` | Start listening for pushes and run deploys |
| `auto-cicd-cli config set-ip <host>` | Save your VPS IP or domain |
| `auto-cicd-cli config set-port <port>` | Save the port (`none` to clear) |
| `auto-cicd-cli config set-route <route>` | Save the webhook path |
| `auto-cicd-cli config set-branch <branch>` | Choose which branch triggers a deploy |
| `auto-cicd-cli config set-deploy [options] -- <command>` | Choose what runs on each push |
| `auto-cicd-cli config clear-deploy` | Remove the deploy command |
| `auto-cicd-cli config clear-secret` | Remove the saved webhook secret |

---

### `setup`

The easiest way to get started. Walks you through everything in one go.

```bash
auto-cicd-cli setup
```

---

### `login` / `logout`

```bash
auto-cicd-cli login
```

You'll see a link and a code:

```
1. Please visit the authorization URL in your browser:
   https://github.com/login/device

2. Enter the following code:
     ABCD-1234

Waiting for authorization...

✓ Logged in as: your-username
```

Open the link on any device, enter the code and approve. To log out:

```bash
auto-cicd-cli logout
```

---

### `status`

Check your settings at any time:

```bash
auto-cicd-cli status
```

```
Authenticated GitHub User: ✓ your-username
Selected Repository:       your-username/my-app
VPS Host / Domain:         203.0.113.10:3000
Webhook Route:             /github-webhook
Generated Webhook URL:     http://203.0.113.10:3000/github-webhook
Remote Webhook Status:     Active
```

---

### `webhook create`

Create a webhook, or change an existing one (new IP, port, route or secret):

```bash
auto-cicd-cli webhook create
```

If a webhook with the same URL already exists, you can **keep**, **update**, or **delete and recreate** it.

> 💡 When updating, enter your secret again. Answering "No" to the secret question removes it.

---

### `serve`

Start listening for pushes:

```bash
auto-cicd-cli serve             # use the saved port
auto-cicd-cli serve -p 3000     # choose a port
```

| Option | Description |
|--------|-------------|
| `-p, --port <port>` | Port to listen on |
| `--allow-unsigned` | Allow deploys without a webhook secret. **Not recommended:** anyone who finds your URL could trigger a deploy. |

Stop it with **Ctrl+C**. If a deploy is running, it finishes first. Press **Ctrl+C** again to stop immediately.

---

### `config`

Change a single setting without running the full setup again:

```bash
auto-cicd-cli config set-ip 203.0.113.10
auto-cicd-cli config set-port 3000
auto-cicd-cli config set-route /github-webhook
auto-cicd-cli config set-branch main
auto-cicd-cli config clear-secret
```

> 💡 `set-ip`, `set-port` and `set-route` only change your local settings. Run `auto-cicd-cli webhook create` afterwards to update GitHub too.

#### `config set-deploy`

Choose what runs on every push:

```bash
auto-cicd-cli config set-deploy --cwd /srv/app --timeout 900 -- ./deploy.sh
```

| Option | Description |
|--------|-------------|
| `--cwd <dir>` | Folder to run the command in (full path, e.g. `/srv/app`) |
| `--timeout <seconds>` | Stop the deploy if it takes longer than this (10–3600, default 600) |

Rules:

- Put the options first, then `--`, then your command.
- For anything with `&&`, pipes or variables, put it in a script (like `deploy.sh`) instead.
- Running `set-deploy` again replaces the old command.

To stop deploying (pushes will only be logged):

```bash
auto-cicd-cli config clear-deploy
```

---

## Writing a Deploy Script

Your script runs inside the `--cwd` folder each time you push. These variables are available:

| Variable | Example |
|----------|---------|
| `AUTO_CICD_REPO` | `your-username/my-app` |
| `AUTO_CICD_BRANCH` | `main` |
| `AUTO_CICD_COMMIT` | `4f2a9c1e...` (may be empty) |

**Node.js app with pm2:**

```bash
#!/usr/bin/env bash
set -euo pipefail
echo "Deploying ${AUTO_CICD_COMMIT:-latest}"

git pull --ff-only
npm ci
npm run build
pm2 restart my-app
```

**Docker Compose app:**

```bash
#!/usr/bin/env bash
set -euo pipefail

git pull --ff-only
docker compose up -d --build
```

**Static site:**

```bash
#!/usr/bin/env bash
set -euo pipefail

git pull --ff-only
npm ci
npm run build
rsync -a --delete dist/ /var/www/my-site/
```

Tips:

- ✅ Restart your app with `pm2`, `docker compose up -d` or `systemctl restart`.
- ❌ Don't start it with a plain `&` at the end (e.g. `node server.js &`).
- ❌ Don't put passwords or API keys in the deploy command. Keep them in your app's `.env` file on the VPS.
- Remember `chmod +x deploy.sh`.

---

## Changing Settings Later

| I want to… | Run |
|------------|-----|
| See my current settings | `auto-cicd-cli status` |
| Change the deploy branch | `auto-cicd-cli config set-branch <branch>` |
| Change the deploy command | `auto-cicd-cli config set-deploy --cwd /srv/app -- ./deploy.sh` |
| Change IP, port, route or secret | `auto-cicd-cli webhook create` (choose **Update**) |
| Pause deploys | `auto-cicd-cli config clear-deploy` |
| Use a different GitHub account | `auto-cicd-cli logout`, then `auto-cicd-cli login` |

After changing the port or secret, restart: `sudo systemctl restart auto-cicd`.

---

## Troubleshooting

Start here: on GitHub open your repo → **Settings → Webhooks →** your webhook → **Recent Deliveries**. Click a delivery to see the response.

| What you see | Fix |
|--------------|-----|
| *"failed to connect"* or timeout | Make sure `serve` is running (`sudo systemctl status auto-cicd`), the port is open in `ufw` **and** your hosting provider's firewall, and the IP is your VPS's public IP. |
| `401` | The secret on GitHub doesn't match. Run `auto-cicd-cli webhook create`, choose **Update**, enter the same secret, then restart the service. |
| `404` | The webhook path doesn't match. Compare the URL on GitHub with `auto-cicd-cli status`. |
| `400` | On GitHub, edit the webhook and set **Content type** to `application/json`. |
| `503 webhook secret required` | Set a secret with `auto-cicd-cli webhook create`, then restart the service. |
| *"A deploy command is configured but no webhook secret is saved"* | Same as above. |
| *"port already in use"* | Something else uses that port. Choose another with `-p`, or stop the other program. |
| `200` but nothing deploys | You pushed to a different branch, or no deploy command is set. Check `auto-cicd-cli status`. |
| `command not found` (npm, pm2, node) in deploy logs | Use full paths in `deploy.sh` (find them with `which npm`). |
| `git pull` permission denied | Add a deploy key ([Step 4](#step-4-clone-your-app)). |
| Service can't find your settings | `User=` in the service file must be the user who ran `setup`. |
| A push was missed while the VPS was down | Open that delivery in **Recent Deliveries** and click **Redeliver**. |

---

## FAQ

**Do I need to run this on my laptop or my VPS?**
Your VPS. Run `setup`, `set-deploy` and `serve` all on the VPS, as the same user.

**Is my GitHub token safe?**
Yes. You log in through GitHub's website, so you never type a token. It's saved only on your machine and never shown in the output.

**Can I deploy more than one branch?**
One branch per setup. Change it any time with `auto-cicd-cli config set-branch <branch>`.

**What if I push twice quickly?**
The current deploy finishes, then the latest push is deployed.

**Can I use my own GitHub OAuth app?**
Yes, optionally. Create one at [GitHub Developer Settings](https://github.com/settings/developers) with **Enable Device Flow** checked, then:

```bash
export GITHUB_CLIENT_ID=your_client_id_here
```

---


