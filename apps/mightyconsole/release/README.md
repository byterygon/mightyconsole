# Mightyconsole

One offline web console for NATS, Kafka with Schema Registry, Kubernetes, Temporal, Docker,
LangGraph, PostgreSQL databases and HTTP APIs (the API client). `RELEASE-NOTES.md` says which tools this build has. Licence: AGPL-3.0-only
(`LICENSE`); the parts it contains are listed in `THIRD-PARTY-NOTICES.txt`. Source:
https://github.com/byterygon/mightyconsole (`apps/mightyconsole`).

> **Everyone signs in.** The server has built-in accounts (anyone who reaches the sign-in page can
> make one unless `[auth] signup = "off"`) and, when configured, sign-in through your identity
> provider (OIDC). What a person may do depends on their **roles** (per tool and risk: read, write,
> destroy and the tool's own extras such as exec); a new account is a `member` with personal
> profiles only, and an administrator gives more. Keep it on `127.0.0.1` (the default) unless you
> trust everyone who can reach the port, and give it a real certificate (`--tls-cert`,
> `--tls-key`) before you expose it.

## Verify the download

```sh
sha256sum -c SHA256SUMS --ignore-missing          # macOS: shasum -a 256 -c SHA256SUMS
```

```powershell
(Get-FileHash .\mightyconsole-<version>-windows-x64.zip -Algorithm SHA256).Hash   # compare with SHA256SUMS
```

## The Byterygon UI site

`byterygon-ui-site-<version>.zip` is separate from the server: every component of the interface with
live examples, the Theme Studio, whole-page blocks and the design rules. Unpack it and open
`index.html` with a double click. It makes no network requests. Its own licences are in the folder.

## Start it

The server is one file with the web UI built in. It needs nothing else and never downloads
anything: no update check, no telemetry, no fonts or scripts from a CDN. It only connects to the
systems your connection profiles name.

```sh
./mightyconsole-server                 # Linux, macOS
mightyconsole-server.exe               # Windows
./mightyconsole-server --help          # every option
```

The builds are not code-signed. macOS refuses an unsigned program downloaded from elsewhere: run
`xattr -d com.apple.quarantine mightyconsole-server` once (or allow it in System Settings >
Privacy & Security). Windows SmartScreen may warn: choose **More info**, then **Run anyway**.

### Or as a container

From GitHub Packages (linux/amd64 and linux/arm64 in one image):

```sh
docker pull ghcr.io/byterygon/mightyconsole:<version>      # e.g. 0.1.0-alpha.1; `alpha` floats, `latest` is 0.1.0 and later
docker run -d --name mightyconsole -p 127.0.0.1:7443:7443 \
  -v mightyconsole-data:/data ghcr.io/byterygon/mightyconsole:<version>
```

On a machine with no network, load the file from this release instead (or move the image with
`docker save ghcr.io/byterygon/mightyconsole:<version> | gzip > mightyconsole-image.tar.gz` on a
connected machine and `docker load -i mightyconsole-image.tar.gz` on the other one):

```sh
docker load -i mightyconsole-<version>-image-linux-amd64.tar.gz      # or -arm64
docker run -d --name mightyconsole -p 127.0.0.1:7443:7443 \
  -v mightyconsole-data:/data byterygon/mightyconsole:<version>
```

The published image carries a build provenance attestation:
`gh attestation verify oci://ghcr.io/byterygon/mightyconsole:<version> --repo byterygon/mightyconsole`.
Images up to 0.1.0 were signed before the repository was renamed (TSK-237, 2026-12-10): verify
them with `--repo byterygon/platform`.

Publish the port on `127.0.0.1` as above. Inside the container the server listens on all of the
container's addresses, so it warns that its certificate is self-signed; the `-p 127.0.0.1:…`
mapping is what keeps it on your machine. Keep host port 7443: the page must be opened at the
origin the server expects (`https://localhost:7443`). Other options go after the image name,
starting with `serve --listen 0.0.0.0:7443`, for example
`… byterygon/mightyconsole:<version> serve --listen 0.0.0.0:7443 --tls-cert /data/cert.pem --tls-key /data/key.pem`.
The image in the file and the one on ghcr.io are the same bytes.

### Or in Kubernetes

**One server per data directory**: one replica, and `strategy: Recreate` so that the old server
stops before the new one starts. Give it a volume on a local or block disk: a network file system
(NFS and the like) is not tested, and the store depends on file locks and on real flushes to
disk. Make the key first, keep a copy of `kek` somewhere safe (losing every copy loses the
secrets), and give it to the cluster as a secret:

```sh
./mightyconsole-server keys generate --out kek
kubectl create secret generic mightyconsole-key --from-file=kek
kubectl apply -f mightyconsole.yaml
kubectl exec deploy/mightyconsole -- /mightyconsole-server reset-admin --print   # admin's password
kubectl port-forward deploy/mightyconsole 7443:7443                            # https://localhost:7443/
```

```yaml
# mightyconsole.yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: mightyconsole-data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 5Gi
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: mightyconsole-config
data:
  config.toml: |
    [[secrets.keys]]
    file = "/etc/mightyconsole/key/kek"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: mightyconsole
spec:
  replicas: 1                   # never more: one server per data directory
  strategy:
    type: Recreate              # the old server stops before the new one starts
  selector:
    matchLabels:
      app: mightyconsole
  template:
    metadata:
      labels:
        app: mightyconsole
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        fsGroup: 65532          # the key file's group: it stays root's, mode 0440
        fsGroupChangePolicy: OnRootMismatch
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: mightyconsole
          image: ghcr.io/byterygon/mightyconsole:<version>
          env:
            - name: MIGHTYCONSOLE_DATA          # a folder in the volume, not the volume itself
              value: /data/mightyconsole
            - name: MIGHTYCONSOLE_CONFIG
              value: /etc/mightyconsole/config/config.toml
          ports:
            - containerPort: 7443
          readinessProbe:
            httpGet:
              path: /healthz
              port: 7443
              scheme: HTTPS
              httpHeaders:
                - name: Host
                  value: localhost:7443
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          volumeMounts:
            - name: data
              mountPath: /data
            - name: config
              mountPath: /etc/mightyconsole/config
              readOnly: true
            - name: key
              mountPath: /etc/mightyconsole/key
              readOnly: true
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: mightyconsole-data
        - name: config
          configMap:
            name: mightyconsole-config
        - name: key
          secret:
            secretName: mightyconsole-key
            defaultMode: 0440
```

The data directory is a folder inside the volume: `fsGroup` makes the volume's own top folder
group-writable, and the server refuses a data directory that others can write to. It makes
`/data/mightyconsole` itself, mode 0700, and `fsGroupChangePolicy: OnRootMismatch` keeps
Kubernetes from changing it at the next start. Should Kubernetes apply `fsGroup` to the whole
volume again anyway (its top folder was changed, or the storage driver applies it itself), the
server refuses to start because its folder became group-writable; give its files back to the
server alone with the files pod below
(`kubectl exec mightyconsole-files -- chmod -R go-rwx /data/mightyconsole`). The key file stays
root's, readable by the group 65532 and nobody else, which the server accepts. Both pods pass a
namespace with the `restricted` Pod Security level. The server is reached through
`kubectl port-forward`; behind an ingress it needs a real certificate (`--tls-cert`,
`--tls-key`) and its address (`--host`, `--public-origin`; `mightyconsole-server --help`).

## Open it

Open **https://localhost:7443/**. On its first start the server makes a self-signed certificate for
`localhost`, `127.0.0.1` and `::1`, keeps it in its data directory and prints its SHA-256
fingerprint. The browser warns once: compare the fingerprint it shows with the printed one, then
accept or trust the certificate. To avoid the warning, give your own certificate, for example from
`mkcert localhost 127.0.0.1 ::1`:

```sh
./mightyconsole-server --tls-cert localhost+2.pem --tls-key localhost+2-key.pem
```

## Sign in

- **The default administrator.** The first start makes the account `admin` with a generated
  password, written to `admin-password` in the data directory (readable by you only). The server
  prints where the file is, never the password. In a container the file is in the `/data` volume
  (the image has no shell, so no `cat`):

  ```sh
  docker cp mightyconsole:/data/admin-password - | tar -xO     # docker cp - writes a tar
  ```

  Sign in as `admin` with it. You must choose a new password first; the file is then deleted.
- **Your own account.** The sign-in page offers **Create an account** (`[auth] signup = "open"`,
  the default). Passwords have at least 12 characters and cannot be one of the most common ones.
  Five wrong passwords lock an account for 15 minutes.
- **Two-step sign-in (TOTP)** is optional per account; `[auth] require_totp = "admins"` or `"all"`
  asks for it at the next sign-in. Keep the recovery codes it shows you.
- **Lost the administrator's password?** On the server's machine (access to the data directory is
  the proof):

  ```sh
  ./mightyconsole-server reset-admin --print                       # or --data DIR
  docker exec mightyconsole /mightyconsole-server reset-admin --print
  ```

  It writes a new password to `admin-password` (`--print` also shows it), unlocks and enables the
  account, removes its TOTP and ends its sessions; the next sign-in must change the password. It
  works with the server running or stopped.
- Sign-in through your identity provider and the other settings: `mightyconsole-server --help`
  (`[auth]` and `[auth.oidc]` in `DATA/config.toml`).

## Where things live

- **Connection profiles and their secrets live on the server**, in `store.redb` in its data
  directory, the secrets encrypted with the server's key (below). A secret is write-only: once
  saved, no page, answer or log shows it again; the server uses it to connect on your behalf.
  Profiles an earlier version kept in the browser move once, with **Move my profiles to the
  server**, which the page offers while the browser still holds some (it saves a backup first and
  resumes if it stops half way). **Settings > Export all profiles** saves their settings, never
  their secrets.
- **The server keeps its certificate, the accounts (`store.redb`) and the audit log** in its data
  directory: `$MIGHTYCONSOLE_DATA` if set, else `~/.local/share/mightyconsole` (Linux),
  `~/Library/Application Support/mightyconsole` (macOS), `%APPDATA%\mightyconsole` (Windows), or
  the `/data` volume in the container. `--data DIR` chooses another one. One server uses a data
  directory at a time.
- **The secret key.** Secrets the server stores are encrypted with a key that the first start
  generates in `keys/kek-<id>.key` in the data directory (the server prints where). **Losing
  every copy of the key loses those secrets.** A key beside the data protects copies of
  `store.redb` (backups) but not a compromise of the machine: move it to a separate mount (a
  container or Kubernetes secret, a tmpfs, removable media) and name it in `DATA/config.toml`:

  ```toml
  [[secrets.keys]]
  file = "/run/secrets/mightyconsole-kek"   # the server's own, mode 0600; or root's, 0440, its group the server's
  ```

  `mightyconsole-server keys generate --out FILE` makes a new key file. A passphrase or a command
  (Vault, a KMS, an HSM) can provide the key instead: `mightyconsole-server --help`, SECRETS. A
  passphrase file takes the owners and modes of a key file, so it too can be a Kubernetes secret.
  The server does not start when a key does not load or a stored secret's key is missing.
  **To rotate the key**, add the new key as the first `[[secrets.keys]]`, keep the old one after
  it, and send the server `SIGHUP` (`kill -HUP <pid>`, `docker kill -s HUP mightyconsole`; on
  Windows, restart it): it switches to the new key without stopping and moves every stored
  secret to it in the background (`mightyconsole-server secrets status` with the server stopped,
  or `admin.secrets.status`, shows the progress). When no secret is left under the old key,
  remove it from the configuration.
- **Basemaps.** MBTiles files you put in `basemaps/` in the data directory are offered as
  backgrounds for the map of a Databases result, to everyone who may read a database connection.
  The server only reads them: regular files ending in `.mbtiles`, no symbolic links. Put a
  finished file there in one step (copy it elsewhere on the same disk, then `mv`): it must not
  change while the server reads it. A backup does not hold them. **Every reader of the Databases
  tool can see the names and contents of all files in this folder: put nothing confidential
  there.**
- **Map sources.** A person who may add connections can also add an internal tile server (a
  MapLibre style, a TileJSON or an XYZ template) under **Map sources** in Databases. The server,
  not the browser, asks it: only GET, only the origins written in the map source.
- **Backups.** Online, while the server runs: an administrator opens **Users and roles →
  Backups** and presses **Back up now** (the call behind it is `admin.backup.snapshot`, for a
  script). The server writes `backups/backup-<utc>.tar` (mode 0600) in the data directory, holding
  the store, the audit log and its checkpoint, and a passphrase's salt and check files; never a
  key file. The tab shows the newest backup still in `backups/` (its name, size and time), and a
  failure such as a full disk. The server never removes a backup: move each one off the machine
  and delete the old ones there. Offline: stop the server and copy the data directory without the
  key files `keys/kek-*.key`. Keep `keys/<id>.salt` and `keys/<id>.check` in the copy: a
  passphrase opens its key only with them. Either way, keep the key file, or the passphrase,
  somewhere else: without it the secrets in a backup cannot be read. To restore:
  `mightyconsole-server restore --data NEW_DIR [--check-secrets] backup-<utc>.tar` (with
  `--check-secrets`, name the key in `[[secrets.keys]]` first), then provide the key file or the
  passphrase and start the server on `NEW_DIR`. Without them the restored server does not start.
  In Docker and Kubernetes: the commands are under "Back up and restore a container" below.
- **Upgrades, and going back to an older release.** A release that changes how `store.redb` is
  kept upgrades it at its first start, after it saves a copy of the store as it was beside it, as
  `store-v<N>.redb` (`N` is the old store version; the copy of an earlier upgrade is removed). It
  does not start when the disk has no room for the copy, and changes nothing. An older release
  does not start on an upgraded store: 0.1.3 and older say `schema version "2" is not one this
  server knows (1)`. To go back, stop the server, put `store-v<N>.redb` in place of `store.redb`
  and start the older release. **Every change made since the upgrade is lost.** A backup restores
  only into the release that made it or a newer one.
- Live connections are held in the server's memory for the browser tab that opened them and are
  released when the tab closes, on Disconnect, or after 10 minutes without use.

## Back up and restore a container

The image has no shell and no `tar`, so files go in and out with `docker cp` and through the
server's own `restore`, which reads the backup from its input.

**Docker** (the container `mightyconsole`, its data in the volume `mightyconsole-data`, the key
the first start generated in it):

```sh
# Back up: Back up now in Users and roles → Backups, then copy the file off the machine.
docker cp mightyconsole:/data/backups/backup-<utc>.tar .
# Once: the key. Keep it somewhere other than the backups (offline, like a password).
(umask 077; docker cp mightyconsole:/data/keys - > mightyconsole-keys.tar)

# Restore into a new volume and a new container (stop the old one first).
docker run --rm -i -v mightyconsole-data-2:/data ghcr.io/byterygon/mightyconsole:<version> \
  restore --data /data /dev/stdin < backup-<utc>.tar
docker create --name mightyconsole-2 -p 127.0.0.1:7443:7443 \
  -v mightyconsole-data-2:/data ghcr.io/byterygon/mightyconsole:<version>
docker cp -a - mightyconsole-2:/data < mightyconsole-keys.tar    # -a keeps its owner and mode
docker start mightyconsole-2
```

**Kubernetes** (`mightyconsole.yaml` above; the key is the `kek` you kept). `kubectl cp` needs
`tar` in the container, so a backup comes out through a small pod beside the server that has it
(on a machine without network, load its image too):

```yaml
# mightyconsole-files.yaml
apiVersion: v1
kind: Pod
metadata:
  name: mightyconsole-files
spec:
  affinity:                     # on the server's node: the volume is ReadWriteOnce
    podAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        - labelSelector:
            matchLabels:
              app: mightyconsole
          topologyKey: kubernetes.io/hostname
  securityContext:
    runAsNonRoot: true
    runAsUser: 65532
    runAsGroup: 65532
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: files
      image: busybox:1.37       # any image with tar
      command: [sleep, "3600"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: [ALL]
      volumeMounts:
        - name: data
          mountPath: /data      # writable: the clean-up and the chmod below write
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: mightyconsole-data
```

```sh
# Back up: Back up now in Users and roles → Backups, then copy the file off the cluster.
kubectl apply -f mightyconsole-files.yaml
kubectl wait --for=condition=Ready pod/mightyconsole-files
kubectl exec mightyconsole-files -- ls /data/mightyconsole/backups
(umask 077; kubectl cp mightyconsole-files:/data/mightyconsole/backups/backup-<utc>.tar backup-<utc>.tar)
kubectl delete pod mightyconsole-files

# Restore into a new folder of the volume through the server's pod (on a new cluster, apply
# mightyconsole.yaml with the kek secret first), then move the server to it.
kubectl exec -i deploy/mightyconsole -- /mightyconsole-server restore \
  --data /data/restored --check-secrets /dev/stdin < backup-<utc>.tar
# In mightyconsole.yaml, set MIGHTYCONSOLE_DATA to /data/restored, then:
kubectl apply -f mightyconsole.yaml
```

The old folder stays in the volume; remove it with the files pod
(`kubectl exec mightyconsole-files -- rm -r /data/mightyconsole`) once the restored server works.

## Run it securely

The server refuses to start in an unsafe configuration and says, all at once, every condition that
failed (`mightyconsole-server config check` makes the same checks without starting, and
`--online` also asks the identity provider): someone must be able to sign in (built-in accounts or
`[auth.oidc]`, and an administrator: the default one or a pinned `[[auth.group_roles]]` mapping
of `admin` without a scope); the OIDC configuration must load; the data directory, `keys/` and
`config.toml` must not be writable by others (it makes the data directory with mode 0700); every
key must load; the audit log must verify (`--audit-new-chain` moves a broken one aside and starts a
new chain that names it). Beyond that:

- **Certificate.** On another machine's network, give a real certificate (`--tls-cert`,
  `--tls-key`). With the generated one the server starts but warns: a first visitor cannot tell
  this server from someone in between.
- **Sign-up.** Anyone who reaches the server can create an account (`[auth] signup = "open"`),
  which starts as a `member` with personal profiles only. On a wide network set `signup = "off"`
  and make the accounts yourself, or sign in through your identity provider.
- **What a profile may reach.** The server never connects to link-local or cloud metadata
  addresses (169.254.169.254 and the like). Everything else, your private networks and the
  server's own machine included, is reachable by default; narrow it in `DATA/config.toml`:

  ```toml
  [outbound]
  allow = ["10.20.0.0/16", "*.corp.example"]   # when set, only these
  deny  = ["127.0.0.0/8", "::1"]               # never these; wins over allow
  ```

  A refused connection says which rule refused it.
- **NATS Monitor.** One Monitor keeps at most 2,000 streams and 10,000 consumers, and says what
  it left out; change it in `DATA/config.toml`:

  ```toml
  [nats.monitor]
  max_streams = 2000
  max_consumers = 10000
  ```
- **API client: open connections.** A request answered with a stream of events stays open: at most
  5 for each person and 50 on the server. Change the second in `DATA/config.toml`:

  ```toml
  [api]
  max_open_connections = 50
  ```
- **API client: the server's own machine.** An API whose base URL or spec link is on `127.0.0.1`
  or `::1` must be marked **On this server's machine**, which only someone with
  `profiles.hostAccess` (the `admin` role) can save: a member who signs up cannot send HTTP to a
  service that listens only on this machine. The check is on the address the server connects to,
  so an API reached through a proxy or an SSH host that runs on this machine gets no mark; add a
  `deny` rule to `[outbound]` above (`127.0.0.0/8`, `::1`) if that matters to you, or only allow
  the networks the APIs live on. Requests go only to the active environment's base URL and below,
  redirects are not followed, and TLS is always verified: an internal certificate needs the API's
  **Pinned CA**, there is no way to skip it. Every send, sync, connect and Test is in the audit
  log with the method, endpoint, status and sizes, never a header, cookie, query or body value.
- **API client: secrets from HashiCorp Vault.** List the vaults a request may read from in
  `DATA/config.toml` (at most 20); a mistake here refuses the start:

  ```toml
  [[vaults]]
  name = "corp"
  kind = "hashicorp"
  address = "https://vault.corp.example:8200"
  ca_file = "/etc/mightyconsole/vault-ca.pem"   # optional
  namespace = "team-a"                          # optional
  ```

  The server has no login of its own: each person stores their Vault token or AppRole, and an API
  has the one its editors stored, so Vault's own policies decide what each may read. A request
  then names a value as `{{vault:corp/secret/data/payments#password}}`: the path as Vault's API
  has it (with `data/` for version 2 of the key-value store) and the key. The server only reads,
  keeps a value in memory for 5 minutes, and writes each read to the audit log with the path and
  key, never the value. The address is not checked against `[outbound]`. Changing it removes the
  logins stored for it at the next start.
- **API client: limits.** Per person, 120 sends a minute over all APIs and 4 in flight per API;
  Test (a discovery with typed credentials) 20 a minute. A request body is at most 1 MiB; a
  response's headers at most 256 KiB and its body 32 MiB (a longer one is cut and marked, and
  `gzip` and `deflate` are undone within the same limit); the call takes at most 30 s unless the
  request sets another (up to 300 s), 10 s to connect; the server holds a large response for 5
  minutes so the page can read it in parts, and never stores it. A spec document is at most
  32 MiB, 127 levels deep, 20,000 endpoints and 10,000 YAML alias expansions; finding it behind a
  Swagger page takes at most 16 fetches. The server keeps the last 20 versions of a spec (at most
  128 MiB compressed), checks the APIs people opened in the last 14 days every 15 minutes as
  `system:api-sync`, and syncs one when it is opened after 10 minutes. A person keeps at most 500
  requests per API, each at most 1 MiB, and 64 MiB over all APIs; an API holds at most 1,000
  samples. A sync never moves a request: the spec's `servers` are shown to the API's editors and
  never become environments by themselves, and changing a base URL removes that environment's
  secrets, the API's and every person's own.
- **API client: scripts.** The JavaScript people write around a request runs on the server, in a
  process of its own: the server starts itself again as `mightyconsole-server script-worker`, with
  an empty environment, and ends it when the scripts end. The script runs inside a WebAssembly
  sandbox in that process, with no files, network or environment. What it sends goes through the
  server, only to the active environment's base URL and below, and each such request is in the audit
  log as `api.send.script`. It never gets the API's credentials. Nothing is fetched to run scripts,
  and there is nothing to install; the service only has to be allowed to start its own binary.
  Scripts that come with an import or a copied sample stay off until the person turns them on.
  Limits: at most 4 of these processes at a time and 2 per person (others wait), so allow up to
  512 MiB each; a script has 5 s of computing and 128 MiB of memory, all scripts of a send 60 s
  and 20 requests of their own, counted in the person's 120 a minute.
- **API client: runs.** A run of a folder or an API lives on the server and goes on when the page
  closes; a restart ends it, and it then says the server restarted. One run per person at a time,
  at most 600 sends a minute, 1,000 repeats, 10,000 sends and one hour. Before every send the
  server checks the person's access again. A protected environment gets only `GET`, `HEAD` and
  `OPTIONS`, and no scripts. The last 20 runs of each person and API are kept for 30 days in the
  data directory, at most 4 MiB each and within the person's 64 MiB, with secrets masked; response
  bodies only when the person asks for them. Data files are not kept, but the details of a request
  keep its own row. Deleting the API or the account removes its runs.
- **Databases: the database's own rights come last.** The server classifies every statement as
  Read, Write or Destructive and lets each person run only what their role allows. It reads only
  the statement's text, though. A view, a trigger, a column default, a user-defined operator or
  cast, a user function called as a column (`t.fn`), or a `DO` block or `EXECUTE` that builds its
  SQL can call functions the text does not show, and so can a function such as
  `pg_terminate_backend`, which also works in a read-only session. Give the connection a database
  login with only the rights its people should have. A connection that viewers use should log in
  as a role with no write grants and without `pg_signal_backend`. Viewers' sessions are read
  only, and statements that write or destroy are refused before they are sent, but the login is
  what the database itself enforces.
  Cancel query and Terminate session in the performance view need `db.destroy`. For the sessions of
  other database roles the login also needs `pg_signal_backend` and `pg_read_all_stats`.
  The functions a read may call are checked by name, so the login should not be able to create
  objects that other people's statements would reach: give viewers' logins no `CREATE` on any
  schema in anyone's `search_path` (PostgreSQL 15 and later already deny it on `public`), and
  remember that an installed extension adds functions of its own. Functions such as
  `pg_stat_get_activity` and `pg_config` count as reads, so the login's own grants decide who sees
  other sessions' statements and the server's paths.
- **Limits.** Sign-in is limited per account (5 wrong passwords lock it for 15 minutes) and per
  client address; Test connection with typed credentials is limited to 20 a minute per person;
  a person keeps at most 200 personal profiles (64 MiB). Behind a reverse proxy every request
  comes from the proxy's address, so the per-address limits are shared by everyone: keep the
  per-account ones, or put the server on its own address.
- **The codec endpoint** (Temporal, "Serve as a codec endpoint") serves a shared or workspace
  profile with the server's own connection, opened with the stored profile's secrets (a personal
  profile only while its owner has it connected). It asks Temporal whether the
  caller's token may read the namespace, and refuses a caller without a token unless the
  profile's **Accept callers without a token** is on (only for a Temporal without authentication).
- **Audit.** Every sign-in, write, destroy, sensitive read, refused call and codec request is in
  the hash-chained log in `audit/`; `mightyconsole-server audit verify` checks it, and with the
  secret key its checkpoint shows a cut tail. There is no copy to a syslog collector
  (`[audit.syslog]` is not built), so someone who can write the data directory can roll back the
  log and its checkpoint together without `audit verify` seeing it.
- **The data directory is the keys to the server**: whoever can write it can run `reset-admin`.
  Keep it readable by the server's user only, and the secret key's file (or its passphrase file)
  by the server's user, or by root and the server's group (a Kubernetes secret), never by everyone.

## Stop it

Press Ctrl+C (or `docker stop mightyconsole`). Nothing needs to be cleaned up.
