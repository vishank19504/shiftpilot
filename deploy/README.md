# Deploy ShiftPilot on a free Ubuntu VM

This setup runs the website, API, AI service and MongoDB on one server. Tailscale Funnel provides the public HTTPS address. The proxy listens on the server's loopback interface and routes the website, API and WebSockets over that address.

## Create the server

1. Sign up for [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/). Oracle may verify a card. Keep the account on its free tier and use resources within the [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).
2. In your home region, create a `VM.Standard.A1.Flex` instance with Ubuntu 24.04 ARM64, 2 OCPUs, 12 GB of RAM and the default boot volume. Add an SSH key and assign a public IP for initial SSH access. Limit inbound SSH to your IP in the instance's network security rules. Funnel handles public web traffic, so the VM's app ports stay private.
3. Save the current project archive as `shiftpilot.zip` in Downloads. Then copy it to the VM and open an SSH session. Replace `KEY_PATH` and `VM_IP` with your private key path and the VM’s public IP.

   ```bash
   chmod 600 "KEY_PATH"
   scp -i "KEY_PATH" ~/Downloads/shiftpilot.zip ubuntu@VM_IP:~/
   ssh -i "KEY_PATH" ubuntu@VM_IP
   ```

## Start ShiftPilot

1. On the Ubuntu VM, install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository) and [Tailscale](https://tailscale.com/docs/install/linux). Run `sudo tailscale up` and open the sign-in link it prints. Enable MagicDNS in your Tailscale account if needed.
2. Unzip and start the stack.

   ```bash
   sudo apt-get update
   sudo apt-get install -y unzip openssl python3 curl
   unzip ~/shiftpilot.zip
   cd ~/shiftpilot
   bash deploy/start.sh
   ```

   The script creates `.env.deploy` with a private session secret, an internal AI token, and separate demo account passwords for admin, manager and workers. It reuses this file on later runs. The hosted database is separate from your Mac's database.
3. Confirm that the website responds on the VM, then turn on Funnel. Follow its enablement prompt if it shows one.

   ```bash
   curl -fsS -o /dev/null http://127.0.0.1:8080/login
   sudo tailscale funnel --bg 8080
   ```

   Open the HTTPS URL printed by Funnel. Sign in with one of the generated passwords from the start script. Share the demo credentials you want visitors to use privately. The offline AI features use the bundled parsers and scheduling solver.

## Manage the deployment

From the project folder on the VM:

```bash
sudo docker compose --env-file .env.deploy -p shiftpilot-cloud -f docker-compose.yml -f deploy/compose.yml ps
sudo docker compose --env-file .env.deploy -p shiftpilot-cloud -f docker-compose.yml -f deploy/compose.yml logs --tail=100
```

Run `bash deploy/start.sh` after updating the project to rebuild with the same database and credentials. To stop serving the site on the public web, run `sudo tailscale funnel --bg 8080 off`. Oracle can reclaim idle free instances, so keep a copy of the ZIP and back up any cloud demo data you want to preserve.
