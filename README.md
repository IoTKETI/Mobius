# Mobius
oneM2M IoT Server Platform

## Version
3.2.1

Mobius is actively maintained and keeps being updated. [Mobius4](https://github.com/iotketi/mobius4) is a **separate edition** of Mobius built for AI integration; it is not the successor of this project. Use Mobius for a standard oneM2M IN-CSE, and Mobius4 when you need the AI integration layer on top of oneM2M.

## Guide

**[Mobius Guide → iotketi.github.io/Mobius](https://iotketi.github.io/Mobius/)** · [한국어](https://iotketi.github.io/Mobius/) · [English](https://iotketi.github.io/Mobius/en/)

A single page per language covering the whole path from first install to daily use:

- **Introduction** — what a oneM2M IN-CSE does, how the resource tree becomes the URL, and which resource types Mobius handles
- **Architecture** — the path a request takes, how the modules divide, master and worker roles, and how the database layer hides the backend
- **Installation** — the two routes, MySQL and SQLite, and what each one needs
- **Running** — the first-start wizard, the settings commands, sealed secrets, the admin console, and what each exit code means
- **Usage** — worked `curl` examples from registering an AE through storing data, discovery, subscriptions and access control

## What's New in 3.2.1

### Dependencies
- The MQTT client `mqtt` is updated from 5.15.2 to 5.18.0. Mobius uses it to send notifications to `mqtt://` subscribers. MQTT.js 5.16.0, 5.17.0 and 5.18.0 fix eleven security advisories; most of them concern MQTT 5 or browser builds, which Mobius does not use (it connects with MQTT 3.1.1 from Node.js). One applies directly.
- The topic of an MQTT notification is built from the subscription's `nu`. In 5.15.2 a topic longer than 65,535 bytes was not refused: part of the packet was left on the connection, the notifications sent after it on that connection never reached the broker, and the connection was dropped (GHSA-pvrg-p9m2-7qv5). With 5.18.0 that one notification fails and is logged as `[noti] fail`, and the notifications to other subscribers are delivered.

### Upgrading from 3.2.0
1. There is no schema change.
2. Run `npm install` so that `node_modules` gets `mqtt` 5.18.0, then restart Mobius. `npm install` leaves a package alone while it satisfies `package.json`, and 3.2.1 raises the minimum to 5.18.0 for that reason.

## What's New in 3.2.0

### Request validation
- A request body that carries `null` no longer stops a worker. A mandatory attribute sent as `null` is rejected like a missing one, and a list attribute with a `null` entry is rejected.
- Numeric attributes accept only non-negative integers (or strings that spell one), boolean attributes only `true` and `false` (or `"true"` and `"false"`), and the `curT0` of a temperature moduleclass only a finite number. Other values get `400 Bad Request` instead of being stored as sent. An empty string counts as no value.
- The `nl` of an AE or remoteCSE must be a string, and the `csz` of an AE a list of strings.
- The originator that creates a resource (`X-M2M-Origin`) and an AE-ID chosen by the client are limited to 45 characters, the width of the creator column. AE `nl`, `csz` and `srv` and remoteCSE `nl` and `srv` are limited to their 45-character columns. Longer values get `400` instead of a `500` from MySQL.
- `daci`, `esi`, `cmlk` and `conr` have no storage and are rejected as undefined attributes.
- A contentInstance larger than the `mbs` of its container is rejected whatever the type of `con`.

### Responses
- Only "no value" markers are removed from a response. `0`, `false` and lists with entries are always returned (an empty container's `cni: 0` in an `rcn=4` response, for example), and the `""` or `[]` of a mandatory attribute (`con: ""`, `mid: []`) is returned as a value.
- The `con` of a contentInstance comes back with the JSON type it was sent with: `0` and `"0"`, `true` and `"true"` are told apart. This needs migration 020 (see Upgrading); without it `con` behaves as in 3.1.
- Subscription `psn`, `pn`, `nsp` and `nec` are returned as numbers and `ln` as a boolean; the `nec` in a notification is a number as well.
- AE `nl`, `csz` and `srv` and remoteCSE `srv` are stored on create and update. An AE `csz` stored by 3.1.3 or earlier is read back as a list.
- A second AE with an AE-ID that is already registered gets `409 Conflict` with `X-M2M-RSC: 4106`.

### Updates
- `null` in an update body deletes the attribute, as oneM2M defines: the attribute returns to the value a create gives it (container `mni` and `mbs` follow the retention policy, multimediaSession `sst` returns to `OFFLINE`) or is left out. A mandatory attribute cannot be deleted and gets `400`.

### Containers
- `disableRetrieval` (`disr`) is enforced. When a container's `disr` is true, retrieving or deleting its contentInstances, `la` and `ol` included, gets `405 Operation Not Allowed` (TS-0004 7.4.7). Creating contentInstances, discovery and retrieving the container with `rcn=4` are not affected.

### SQLite
- SQLite handles every resource type MySQL handles and gives the same responses: a duplicate AE-ID gets `409`, and identifiers, names and labels are matched case-sensitively, `?lbl=` included.
- The connection settings are applied one at a time, so case-sensitive matching takes effect on every worker.

### Other
- multimediaSession and node record their creator, so the AE that created one can update and delete it. The `sid` of a multimediaSession is its short resource id.
- The deviceLabel of a device-info mgmtObj is stored in the column `dlb`, its oneM2M short name.
- The ACP audit history keeps changes made by originators longer than 45 characters on MySQL.

### Upgrading from 3.1.3
1. The schema has three new migrations. A fresh install needs none of them, because `mobius/db/mobiusdb.sql` and the SQLite schema already include them. An existing database gets them with `node tools/migrate.js` and the `migrations/` folder on the `lite` branch. The new code also runs without them.
   - `020-cin-con-type` adds `cin.con_type` (MySQL and SQLite; instant on MySQL 8.0, no backfill). Restart Mobius after applying it: `con` keeps its type from then on.
   - `021-acp-audit-origin-text` changes `acp_audit.origin` to `text` (MySQL).
   - `022-mgo-rename-dbl-dlb` renames `mgo.dbl` to `dlb` (MySQL 8.0.28 or later, SQLite 3.25 or later; instant).
2. An existing SQLite file gains the tables of the other resource types at its next start. If it holds two AEs with the same AE-ID, or two resources with the same short id, the uniqueness indexes are not created until the duplicates are removed; the startup log names the table and what to run.
3. Clients that send values the new checks reject (fractions or negatives in numeric attributes, `1` or `"yes"` for a boolean, objects in `nl`, originators longer than 45 characters) get `400` and must send valid values. Clients that read `con` as a string should accept numbers, booleans and objects once migration 020 is applied.

## What's New in 3.1.3

### Dependencies
- The npm packages `ip` and `merge` are removed. Dependabot reported both (`ip` CVE-2024-29415, `merge` CVE-2020-28499); Mobius did not call the affected functions, but the alerts stay open while the packages are listed.
- The host address in the CSEBase `poa` and in the startup log is read with Node's `os` module, using the rule `ip.address()` used: the first IPv4 address that is not a loopback, in interface order, or `127.0.0.1` when there is none.
- Shallow object merges use `Object.assign`.

### Upgrading from 3.1.2
1. There is no schema change; restarting on the new code is enough.
2. `npm prune` removes the two packages from an existing `node_modules`. Leaving them there does no harm, because nothing loads them.

## What's New in 3.1.2

### Configuration
- The default backend is SQLite. A `conf.json` without a `db` key starts on SQLite, `npm run conf -- unset db` returns to SQLite, and the first-start wizard lists SQLite first so pressing Enter picks it.

### Upgrading from 3.1.1
1. There is no schema change; restarting on the new code is enough.
2. A MySQL installation whose `conf.json` has no `db` key would now start on an empty SQLite database. Set it before restarting: `npm run conf -- set db mysql`.

## What's New in 3.1.1

### Configuration
- The database backend is chosen by the `db` key in `conf.json` only. A backend argument (`node mobius.js sqlite`, `node mobius.js mysql`) no longer overrides it, and the admin console (`node admin/server.js`) follows the same key. To switch, run `npm run conf -- set db sqlite` (or `mysql`) and start Mobius again.
- The first-start wizard always asks for the database, whatever arguments are given.

### Upgrading from 3.1.0
1. There is no schema change; restarting on the new code is enough.
2. If you start Mobius with a backend argument, set `db` in `conf.json` to that backend before restarting, because the argument is now ignored.

## What's New in 3.1

### Admin console
- The console can run together with Mobius. With `adminAutoStart` set to `on`, `node mobius.js` starts `admin/server.js` as a child process of the master, starts it again when it dies and stops it when Mobius stops. A console that fails right after starting (no `adminPassword`, port in use) is not restarted, and Mobius keeps running.
- The screens are reorganised under one navigation: status, resource management, access control, subscriptions and verification.
- Access control: create an ACP under an AE and attach or detach `acpi` by picking from a list, with the verdict matrix previewed before saving.
- Subscriptions are grouped by notification endpoint with the core's reachability verdict; broken subscriptions can be deleted as a batch.
- Detection of unconnected (orphan) resources runs as a background job that scans in chunks, keeps a sample and can continue where the previous run stopped. contentInstance rows left only in `lookup` ("data without content") can be reviewed and deleted.
- A statistics screen shows the daily request counts, the number of AEs and the stored contentInstance bytes.
- Batch jobs report skipped items by kind (nothing to do, excluded, needs another look), so a finished job says whether the cleanup is complete.

### Core
- `/hit`, `/total_ae` and `/total_cbs` are no longer served by the core. They answered without authentication, ahead of the header and access control checks; the console now provides them behind its session (`/api/stats/*`), and the three URLs return 404 from the core.
- The attribute lists per resource type moved from `mobius/resource.js` to `mobius/attr_lists.js`. `mobius/expiry_policy.js` derives from them which types accept an `et` update, and the console's expiry screen reads that instead of keeping its own constants.

### Configuration
- New key `adminAutoStart` (`on` / `off`, default `off`).
- A port written as a JSON number in `conf.json` (`"csebaseport": 7579`) is accepted by `npm run conf` the same way the server accepts it.

### Upgrading from 3.0
1. There is no schema change; restarting on the new code is enough.
2. The console front end (`admin/web`) now depends on `vue-router`. If you build it yourself, run `npm install` in `admin/web` again before building.

## What's New in 3.0

Mobius 3.0 is a rewrite of the server core on the same oneM2M resource model and API. The main items:

### Database layer
- One database facade (`mobius/db/`) with two adapters: MySQL (`mysql2` driver) and SQLite. The backend is a name in `conf.json` (`db`); adding a backend is adding one adapter file.
- Every SQL statement is built with the knex query builder and executed with bound values. No string interpolation remains, which closes the discovery-parameter SQL injection reported against 2.5.15 and earlier at its root.
- A fresh MySQL install is one import of `mobius/db/mobiusdb.sql`: the file carries the tables, the indexes and the migration ledger. Schema changes for existing installs are `migrations/001` to `019`, applied with `node tools/migrate.js`.
- Identifiers and names are compared byte for byte (binary collation), as oneM2M requires; `rn`, `sri` and `spi` are 200 characters wide.

### SQLite support
Mobius runs on SQLite as well as MySQL. SQLite requires no separate database server and creates its schema automatically at startup, which makes it suitable for embedded gateways, development and small deployments. The backend is chosen by the `db` option in `conf.json` and by nothing else. See [Configuration](#configuration).

The SQLite backend accepts the same resource types as MySQL and answers the same requests with the same responses: a second AE with an AE-ID that is already registered gets `409 Conflict`, and identifiers, names and labels are matched case-sensitively. An existing SQLite file gains the tables it lacks at its next start. If that file already holds two AEs with the same AE-ID, or two resources with the same short id, the uniqueness indexes are not created until the duplicates are removed; the startup log names the table and what to run.

### Configuration
- `conf.json` is the only configuration; nothing is hard-coded in the source. `mobius/conf_schema.js` declares every key with its type, default, when it takes effect and help text.
- The first start asks seven questions and writes `conf.json`. `npm run conf` lists and edits keys; `npm run status` shows the running master, its port and the keys waiting for a restart.
- `dbpass` and `superUser` are sealed (`conf.seal.json`): they are changed through `npm run setup` only, and a hand-edited value is refused at boot.

### Request handling
- Every request is settled exactly once: one settlement function sends the response and returns the database connection, so a lost or doubled response can no longer hang a connection or crash a worker.
- Result codes live in one catalogue (`mobius/rsc.js`, `mobius/reason.js`): one HTTP status per oneM2M response status code, following TS-0009.
- JSON only. XML and CBOR request bodies are rejected with `400`; responses and notifications are always JSON.
- Request bodies are capped (`maxBodyBytes`, default 10 MB, `413` when exceeded). Resource names, structured paths and client-supplied AE-IDs are length-checked (`400`); the AE-ID format itself is not checked.
- Outgoing requests (remoteCSE forwarding, group fan-out, notifications) carry a timeout and ask for JSON.

### Discovery and identifiers
- Discovery runs as a recursive CTE for the skeleton plus batched child queries on both backends. `lim` and `ofst` are global, and a truncated result carries `X-M2M-CTS` / `X-M2M-CTO`.
- `la` / `ol` read the `(pi, ty, ct)` index directly; the time-window retry is gone.
- Short resource ids (the `ri` in responses, the `aei` of an AE) are generated unique across cluster workers and enforced UNIQUE in the database.
- Group fan-out sends member requests in parallel (at most 8 at a time) and aggregates them in member order.

### Notifications
- Subscriptions are read from the `sub` table at every write; the subscription copy on the parent resource is gone.
- Delivery is fire-and-forget over HTTP, CoAP and MQTT, in event order with no artificial delay. Every delivery is classified (`ok` / `reject` / `fail` / `unknown`) in the log together with the subscription id.
- MQTT notifications are not queued while the broker is unreachable, and broker disconnects are logged.

### Cluster and operations
- Container counters (`cni`, `cbs`) are updated by relative increment inside the contentInstance insert transaction. Retention (`mni` / `mbs`) and counter reconciliation run in the master only and count live rows before deleting anything.
- Startup failures exit instead of leaving a process without ports: missing `conf.json` (exit 13), broken seal (14), port in use (12), no database (1).
- Per-request stdout logging is gone; the request time is the last field of `log/access-*.log`. The super-user origin is never written to logs.
- A boot record (`log/mobius-boot.jsonl`) shows which configuration the running server actually applied.

### Admin console
- `admin/` is an operator console that runs as a separate process (`node admin/server.js`): expired resources, orphan rows, access control policy review and simulation, batch deletion. It uses the core database facade and the core policy tables. Configuration and process control are deliberately not part of the web UI.

### Removed
- The MQTT, CoAP and WebSocket request bindings (the protocol proxies). HTTP is the only request binding; three years of traffic showed http 124,988,941 / mqtt 32 / coap 0 / ws 0.
- ASN-CSE / MN-CSE modes; the `timeSeries` / `timeSeriesInstance`, `request` and transaction (`tm` / `tr`) resource types; non-blocking requests (`rt=1` / `rt=2` are answered as unsupported); the semantic broker; the AE notification relay; subscription verification requests; WebSocket notification delivery.
- The per-worker resource cache and the legacy database paths.

### Tests
- `npm test` runs 1,642 tests under the Node.js test runner without MySQL. `npm run test:mysql` installs the schema into a scratch database, runs the request-path queries for real and checks their execution plans.

### Upgrading from 2.x
1. Apply pending migrations before starting the new core: `node tools/migrate.js --check mysql`, then `--apply`. Migration 018 rewrites the identifier columns and blocks writes for hours on a large database, so schedule it. For an existing SQLite file use `--check sqlite` / `--apply sqlite`.
2. Create the secret seal once: run `npm run setup -- --superuser` and press Enter (the value is kept). `--dbpass` follows the same rule.
3. In `conf.json`, `usesqlite` is replaced by `db` (`"mysql"` or `"sqlite"`). `cntManPort`, `pxyWsPort`, `pxyMqttPort`, `wsAllowedOrigins`, `sgnManPort`, `hitManPort` and `adminPm2Name` are no longer read; `npm run conf` reports unknown keys.
4. Clients using the MQTT, CoAP or WebSocket request bindings must move to HTTP; clients sending XML or CBOR must send JSON.
5. Applications relying on `timeSeries` / `timeSeriesInstance` must migrate to `container` / `contentInstance`. Applications relying on notification retry or automatic subscription removal must handle delivery reliability on their side.
6. Upgrading from 2.5 or earlier: the `cnt` counters were widened in 2.6 and existing installations must apply this change as well:
```sql
ALTER TABLE cnt
  MODIFY mni bigint unsigned NOT NULL,
  MODIFY mbs bigint unsigned NOT NULL,
  MODIFY cni bigint unsigned NOT NULL,
  MODIFY cbs bigint unsigned NOT NULL;
```

## Introduction
Mobius is the open source IoT server platform based on the oneM2M (http://www.oneM2M.org) standard. As oneM2M specifies, Mobius provides common services functions (e.g. registration, data management, subscription/notification, security) as middleware to IoT applications of different service domains. Not just oneM2M devices, but also non-oneM2M devices (i.e. by oneM2M interworking specifications and KETI TAS) can connect to Mobius.

## Certification
Mobius has been received certification of ‘oneM2M standard’ by TTA (Telecommunications Technology Association). oneM2M Certification guarantees that oneM2M products meet oneM2M Specification and Test requirements which ensure interoperability. As Mobius is certified, it will be used as a golden sample to validate test cases and testing system.

<div align="center">
<img src="https://user-images.githubusercontent.com/29790334/40639101-e9ecd06c-6349-11e8-9fc2-0806d9bf5dc7.png" width="800"/>
</div>

TRSL (Test Requirements Status List) is available on oneM2M certification website (http://www.onem2mcert.com/sub/sub05_01.php).

## System Stucture
In oneM2M architecture, Mobius implements the IN-CSE which is the cloud server in the infrastructure domain. IoT applications communicate with field domain IoT gateways/devices via Mobius.

<div align="center">
<img src="https://user-images.githubusercontent.com/29790334/28322739-d7fddbc4-6c11-11e7-9180-827be6d997f0.png" width="800"/>
</div>

## Connectivity Stucture
To enable Internet of Things, things are connected to &Cube via TAS (Thing Adaptation Software), then &Cube communicate with Mobius over oneM2M standard APIs. Also IoT applications use oneM2M standard APIs to retrieve thing data control things of Mobius.

<div align="center">
<img src="https://user-images.githubusercontent.com/29790334/28322868-33e97f4c-6c12-11e7-97fc-6de66c06add7.png" width="800"/>
</div>

## Software Architecture

Mobius runs as a Node.js cluster: a master process and one worker per CPU core. Workers handle the
requests. The master handles none of them and instead runs the two periodic jobs, the retention
sweep and the counter reconcile, and restarts any worker that dies.

Inside a worker a request always takes the same path. `app.js` collects the body, validates the
headers, resolves the resource type and routes the request; `security.js` checks it against the
access policy; `resource.js` carries out the operation; and `sql_action.js` builds the statement.
The facade in `mobius/db/` then hands that statement to the adapter for whichever backend is
configured, which is why core code never mentions MySQL or SQLite by name. Every value reaches the
database as a binding.

The response leaves through `responder.js` and nowhere else, while `settle.js` guarantees that
sending it and returning the database connection each happen exactly once. Subscription
notifications are a separate path: `sgn.js` and `sgn_man.js` deliver them over HTTP, CoAP or MQTT,
depending on the address the subscriber registered.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img src="assets/architecture.svg" alt="Mobius 3.0 architecture" width="820"/>
</picture>
</div>

## Supported Protocol Bindings

| | Bindings | Notes |
|---|---|---|
| Requests | HTTP | The only request binding. The MQTT, CoAP and WebSocket bindings of 2.x (the `pxy_mqtt`, `pxy_coap` and `pxy_ws` proxies) have been removed, so a client that used one of them has to move to HTTP |
| Notifications | HTTP, CoAP, MQTT | The scheme of the subscription's `nu` decides which one is used (`http://`, `coap://`, `mqtt://`). A `ws://` address is still accepted but nothing is ever delivered to it |
| Serialization | JSON | A request body sent as XML or CBOR is refused with 400, and responses and notifications are always JSON |

An MQTT broker is therefore needed only when subscriptions deliver to `mqtt://` addresses.

## Installation
Mobius runs on Node.js and keeps its resources in MySQL or SQLite. There is no build step, so
installing it means getting the source, installing the modules, preparing the database and
starting the server once to answer the setup questions.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/install-order-dark.svg">
  <img src="assets/install-order.svg" alt="Installation order: Node.js, then the source and its modules, then the database, then the first start" width="820"/>
</picture>
</div>

| What | Needed | Why |
|---|---|---|
| [Node.js](https://nodejs.org/) | Always | The runtime Mobius executes on. An LTS release is recommended |
| [MySQL](https://www.mysql.com/downloads/) | For a large deployment | Carries the installations in the field, up to tens of millions of resources |
| SQLite | Comes with the modules | Nothing to install and no schema to import, which makes it the quickest way to try Mobius. See [SQLite support](#sqlite-support) |
| [Mosquitto](https://mosquitto.org/) | Only for MQTT notifications | Any MQTT broker will do. Skip it when notifications go over HTTP |

Get the source and install the modules:

```bash
git clone https://github.com/IoTKETI/Mobius.git
cd Mobius
npm install
```

**On MySQL, importing the schema is the whole installation.** Create one database and import
`mobius/db/mobiusdb.sql` into it. That file carries the tables, the indexes and the migration
ledger, so a new database starts in the same state as a fully migrated deployment and nothing
is left to apply by hand. The one thing a schema file cannot carry is the MySQL server
settings, and Mobius applies those itself on the first start.

```bash
mysql -u root -p -e "CREATE DATABASE mobiusdb DEFAULT CHARACTER SET utf8mb3;"
mysql -u root -p mobiusdb < mobius/db/mobiusdb.sql
```

On SQLite there is nothing to prepare at all. The store file and its tables are created the
first time the server starts.

The [guide](https://iotketi.github.io/Mobius/) covers the same installation in more detail and
also shows how to do the MySQL step with MySQL Workbench.

## Configuration
Everything Mobius reads sits in one file, `conf.json`. It is not part of the repository, so the
first start creates it: run `node mobius.js` in an interactive terminal and it asks seven
questions — database, database password, CSE name, CSE-ID, SP-ID, super-user origin and HTTP
port — writes the file and then boots.

```bash
node mobius.js         # first run: asks, writes conf.json, starts
npm run setup          # the same questions without starting the server
```

Every other setting has a default. Inspect and change them from the command line. There is no
web page for this, because `conf.json` holds the master keys.

```bash
npm run conf                        # every key, its value in the file, and whether the running server has applied it
npm run conf -- set cseBase Vita    # gated keys print a warning and ask you to type the key name
npm run conf -- edit                # walk through the user keys one by one; Enter keeps the current value
npm run conf -- --all               # advanced keys as well
npm run status                      # master pid, port, boot record, keys waiting for a restart
```

`dbpass` and `superUser` are stored in plain text, and the wizard hides them while you type. To
enter one again later, run `npm run setup -- --dbpass` or `npm run setup -- --superuser`. Both
read from a prompt and never from a command-line argument.

Those two secrets are also sealed against hand-editing. Mobius keeps `conf.seal.json` beside
`conf.json` and refuses to boot when either value has been changed in an editor. An installation
made before the seal existed does not have one yet, so run `npm run setup -- --superuser` once
and press **Enter**: the value stays as it is and the seal is created.

### Default Retention Policies (optional)
By default a container created without `mni` / `mbs` uses the Mobius defaults. If a deployment needs different defaults for particular container paths, they can be declared in `conf.json` as `retentionPolicies`. Omit the key to disable the feature entirely.

```
{
  "retentionPolicies": [
    {"match": "contains", "value": "/Simul_", "mni": "10000"},
    {"match": "regex", "value": "/\\d{4}_\\d{2}_\\d{2}_T_\\d{2}_\\d{2}$",
     "mni": "3153600000", "mbs": "1099511627776"},
    {"match": "suffix", "value": "/archive", "mni": "100000"}
  ]
}
```

- `match` — `contains` (default), `prefix`, `suffix` or `regex`, compared against the container resource identifier
- `value` — the string or JavaScript regular expression source to compare with
- `mni` / `mbs` — either may be omitted, in which case the Mobius default applies

The first matching rule wins, so array order is priority order. A rule that is malformed is reported on the console and skipped rather than blocking container creation. A value explicitly supplied by the client in the CREATE request always takes precedence over these defaults, as required by oneM2M.

## Run
```bash
node mobius.js          # npm start does the same
```

The backend follows the `db` key in `conf.json`; without the key it is SQLite, and the setup
questions offer SQLite first, so pressing Enter picks it. To switch, change that key, for example
with `npm run conf -- set db mysql`, and start Mobius again.

When `conf.json` is missing and the terminal is interactive, `node mobius.js` runs the setup
questions itself. When it is missing and the output is not a terminal, which is what happens
under a service manager or when the output is redirected to a file, Mobius stops without
creating the file, and it has to be started once from a terminal instead. When the HTTP port is
already held by something else, Mobius exits with code 12 rather than respawning workers
forever.

Once it is up, `npm run status` reports the master process, the port it is listening on and any
setting that is waiting for a restart.

## Library Dependencies
`npm install` brings in everything listed in `package.json`, and nothing has to be installed by
hand. The ones that shape the server are Express for HTTP, Knex for building the statements,
`mysql2` and `sqlite3` for the two database backends, and `mqtt` and `coap` for delivering
notifications.

## Document
The full guide is published at **[iotketi.github.io/Mobius](https://iotketi.github.io/Mobius/)** in [Korean](https://iotketi.github.io/Mobius/) and [English](https://iotketi.github.io/Mobius/en/). It covers the same ground as the sections above and adds the architecture and usage material, so it is the place to start.

The legacy installation guide PDFs were removed from this repository as they no longer matched the current version.

# Author
Il Yeup Ahn (iyahn@keti.re.kr)<br/>
IoT Platform Center, Korea Electronics Technology Institute (KETI)
