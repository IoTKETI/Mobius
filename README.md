# Mobius
oneM2M IoT Server Platform

## Version
4.4.0

Mobius is actively maintained and keeps being updated. [Mobius4](https://github.com/iotketi/mobius4) is a **separate edition** of Mobius built for AI integration; it is not the successor of this project. Use Mobius for a standard oneM2M IN-CSE, and Mobius4 when you need the AI integration layer on top of oneM2M.

## Guide

**[Mobius Guide → iotketi.github.io/Mobius](https://iotketi.github.io/Mobius/)** · [한국어](https://iotketi.github.io/Mobius/) · [English](https://iotketi.github.io/Mobius/en/)

A single page per language covering the whole path from first install to daily use:

- **Introduction** — what a oneM2M IN-CSE does, how the resource tree becomes the URL, and which resource types Mobius handles
- **Architecture** — the path a request takes, how the modules divide, master and worker roles, and how the database layer hides the backend
- **Installation** — the two routes, MySQL and SQLite, and what each one needs
- **Running** — the first-start wizard, the settings commands, sealed secrets, the admin console, and what each exit code means
- **Usage** — worked `curl` examples from registering an AE through storing data, discovery, subscriptions and access control

## What's New in 4.4.0

### Stability
- Several malformed requests ended the worker that handled them, and the other requests in that worker were lost with it. Some needed no authentication. They are now refused with `400` or `404`, or the odd part is ignored:
  - an address without a path, such as `GET *`
  - a query parameter or an attribute named like a built-in object property, such as `hasOwnProperty` or `toString`
  - an object where an attribute takes a string
  - an `nu`, `poa` or `mid` entry that is not a string, and an `nu` or `poa` entry that cannot be read as an address

### Access control
- `acip` takes address ranges as well as single addresses: `10.0.0.0/8` for `ipv4`, `2001:db8::/32` for `ipv6`.
- A malformed rule is refused with `400`: an `acip` that is not an object, has a name other than `ipv4` and `ipv6`, holds something other than a list or a range that cannot be read, and any name in a rule or in `acco` that TS-0004 does not define, such as `acro` for `acor`. Earlier versions stored such a rule and left out the condition they could not read, so it could let through the requests it was meant to stop.

### Subscriptions
- Creating a subscription counts as creating a child resource. The subscriptions with `net` 3 that are already on the same resource receive a notification that carries the new `m2m:sub`.
- The `nu` of a subscription update is checked like the one of a create: a resource identifier that points to nothing is refused with `500` (`5204`). Both accept every form of identifier that notifications can be delivered to.
- `net` and `nct` have to fit each other as in TS-0001: `net` 6 and 7 stand alone, `nct` 4 goes only with `net` 6, and `net` 7 takes only `nct` 2. Other combinations are refused with `400`.
- `rl` is stored and returned as the object that was sent.

### Admin console
- The setup questions ask for the login and password of the console administrator, so the console can be used right after the first start.
- The console can be opened from another computer on the same network. The setup questions ask for it, and the new key `adminLan` changes it later. Mobius prints the address at the end of its start-up log, and `npm run status` prints it again.
- A new screen finds the AEs and containers that have not been used for 6 months, 1, 2 or 3 years. It only lists them.
- The list of expired resources leaves out contentInstances, which are deleted with their container, and counts the rest completely. On a large MySQL table the list used to end in a timeout.
- When the console is opened without a proxy, the address has to be an IP address, `localhost` or the name of the computer. Other host names are refused with `403`, which keeps web pages elsewhere from reaching the console through the browser of a computer on the network.
- `npm run conf` also shows whether the console keys have been applied.

### Upgrading from 4.3
1. There is no migration and no new dependency.
2. Check what you run against the changes above:
   - A receiver whose subscription has `net` 3 should expect `m2m:sub`. To receive only contentInstances, add `"chty": [4]` to `enc`.
   - Policies that are already stored are not checked again. Look for misspelled names in `acr`, `acco` and `acip`, and correct them. An address range in `acip` matched nothing before and now admits the addresses in it.
   - A console opened under a host name of your own without nginx has to be opened by IP address or computer name.
3. Get the code, build the console screens again with `cd admin/web && npm install && npm run build`, and start Mobius.
4. To open the console to the same network, run `npm run conf -- set adminLan on` and restart. Existing accounts stay as they are.

To go back to 4.3, start the old code. The database is the same.

## What's New in 4.3.0

### Containers
- A PUT that raises `mni` or `mbs` and a DELETE of a contentInstance no longer delete the contentInstances hidden outside the limits first. A PUT that sets `mni` or `mbs` and a DELETE of a contentInstance store a hiding boundary for the container in the new table `cnt_hide`, and the contentInstances at or below it stay hidden until the retention sweep deletes them. The time of these requests no longer grows with the number of hidden contentInstances: in a local MySQL test on a container holding 20,000 hidden ones, the DELETE took 8 ms and the PUT 5 ms.
- The retention sweep first deletes the contentInstances at or below a boundary, then those outside the limits, one row at a time. A create no longer deadlocks with the sweep in a container that receives several contentInstances in the same second; such a create was answered with `500`. The sweep deletes fewer rows per second than 4.2 did, about 1,400 instead of 3,600 in a local test. On a large table the cascade of each deleted row takes most of the time, so the difference there is smaller.
- A DELETE of a contentInstance updates the parent container in the same transaction. When that update fails, the DELETE answers `500` and deletes nothing; 4.2 deleted the contentInstance and answered `200`.
- A DELETE of `…/ol` that runs while a create pushes the oldest contentInstance out of the limits answers `404` and deletes nothing.

### Upgrading from 4.2
1. Back up the database. There is no new dependency.
2. With MySQL, apply migration `031-cnt-hide` before starting 4.3.0. It only creates one empty table, so it may run while 4.2 is still running. On `lite` the next start applies it instead, and a fresh install already has the table.
   ```bash
   git fetch origin lite
   git restore --source=FETCH_HEAD -- migrations    # only on master
   node tools/migrate.js --check                    # lists what is pending, changes nothing
   node tools/migrate.js --apply
   ```
3. With SQLite there is nothing to apply: the next start creates the table.
4. Start Mobius.

If 4.3.0 starts on MySQL without migration 031, it still creates resources, but it answers `500` to retrieving a container or a contentInstance (also `la` and `ol`), to a discovery that finds contentInstances, to a DELETE of a contentInstance and to a PUT of `mni` or `mbs`, and the retention sweep deletes nothing. Applying the migration while 4.3.0 runs ends this without a restart.

To go back to 4.2, wait until `cnt_hide` is empty (`SELECT COUNT(*) FROM cnt_hide;`); the retention sweep removes a row once it has deleted the contentInstances at or below that boundary. Then stop Mobius and start the old code. 4.2 does not read the table, so it can stay. If rows are left in it, 4.2 shows again those of their hidden contentInstances that its limits allow.

## What's New in 4.2.0

### Admin console
- The console is a web portal with accounts. A user signs up and then sees, creates, changes and deletes the resources under the AEs linked to the account. The console sends those writes to the oneM2M API with the AE's own identifier as the originator, so the access control policies apply to them as they apply to the device.
- An AE is linked to an account when the user creates it in the console, or when an administrator approves the user's link request for an existing AE. The link follows the AE identifier, so an AE that is deleted and registered again with the same identifier stays linked.
- Administrators manage the users and the AEs, approve link requests and read the console log, which records every write and every locked sign-in. The operator screens (expired and unconnected resources, access control policies, subscriptions, batch jobs) are for administrators only.
- The master always starts the management process, which serves the console on `127.0.0.1:7580`, and starts it again when it stops. The keys `adminPassword` and `adminAutoStart` are no longer read. The new key `adminCsePublicUrl` is the address devices use to reach Mobius, shown in the device guide of the console.
- On the first start an administrator `admin` with the password `admin` is created. It signs in only from the server itself and has to change its name and password first. Sign-in and sign-up are refused over plain HTTP from another host, so put nginx with HTTPS in front of the console (see Run, Admin console). `node tools/console-account.js reset <login>` resets a password on the server.
- The daily request counts (hit) are written by the management process. Workers no longer write them to the database.

### Access control
- `acip` (the allowed IP addresses of an access control rule) is checked against the address of the connection only. The request header `remoteaddress` is no longer read, because a client could set it to pass the check.

### Code structure
- Request handling moved out of `app.js` into the HTTP binding `mobius/http/`, and the core reads the oneM2M request fields (`fr`, `to`, `pc` and so on) instead of the HTTP request. The SQL builders are split by area under `mobius/sql/`, and `mobius/sql_action.js` exports them all as before. Create and update choose the write for each resource type from one table in `mobius/type_writers.js`.
- The oneM2M API answers every request as 4.1.0 did, apart from `acip` above.

### Upgrading from 4.1
1. Back up the database. There is no new dependency.
2. With MySQL, apply migration `030-console-accounts`. It only creates four empty tables, so it may run while 4.1 is still running. On `lite` the next start applies it instead, and a fresh install already has the tables.
   ```bash
   git fetch origin lite
   git restore --source=FETCH_HEAD -- migrations    # only on master
   node tools/migrate.js --check                    # lists what is pending, changes nothing
   node tools/migrate.js --apply
   ```
3. With SQLite there is nothing to apply: the next start creates the tables.
4. Build the console screens once: `cd admin/web && npm install && npm run build`.
5. Start Mobius. The keys `adminPassword` and `adminAutoStart` can be removed from `conf.json`; they are no longer read.
6. Sign in to the console from the server as `admin` / `admin` and change the name and password.

The management process holds its own connection pool, so Mobius needs `dbConnectionLimit` × (CPU cores + 3) connections. With MySQL it raises `max_connections` at start when that is lower, as before.

The console changes a resource whose name contains characters outside ASCII, `?`, `#` or `%` only when `lookup.sri` has its unique index (migration `019-lookup-sri-unique`). Without it the console answers `BAD_PATH` for that resource and the management process logs a warning at start.

If 4.2.0 starts on MySQL without migration 030, the oneM2M API answers as usual, but the management process stops at start and is started again, at most once a minute, until the tables exist.

To go back to 4.1, stop Mobius and start the old code. 4.1 does not read the console tables, so they can stay.

## What's New in 4.1.0

### Creating resources
- A create writes the resource and everything that changes with it in one transaction. A failure leaves nothing behind and is answered with `500`.
- With MySQL a new contentInstance raises the parent's `cni`, `cbs` and `st` in one trigger statement, and the container stays locked only from that statement to the commit. Clients writing to one container at once wait less for each other: in a local test with 24 clients on one container, a create took 26.8 ms at the median instead of 46.5 ms, and 865 creates per second went through instead of 502.

### Counters
- The counter reconcile and the retention sweep compare the stored `cni` and `cbs` with the contentInstance rows in one statement and correct a difference at once, also in a container that holds an index row without its contentInstance.

### SQLite
- SQLite runs the same transactions as MySQL. While one request of a worker holds a transaction, the other requests of that worker wait for it, for at most `sqliteBusyTimeoutMs`.
- The size filters of discovery (`sza`, `szb`) run the same query as with MySQL.

### Upgrading from 4.0
1. Back up the database. There is no new dependency.
2. With MySQL, stop Mobius, get the new code and apply the migrations while it is stopped. On `lite` the next start applies them instead. A fresh install needs none of this, because the schema files already include them.
   ```bash
   git fetch origin lite
   git restore --source=FETCH_HEAD -- migrations    # only on master
   node tools/migrate.js --check                    # lists what is pending, changes nothing
   node tools/migrate.js --apply
   ```
   - `028-cin-counter-trigger` and `029-counter-triggers-unify` replace the counter triggers of 026 (instant). Never apply them while 4.0 is running, because both would raise `st`. When the server has binary logging on, an account other than root may also need `log_bin_trust_function_creators = 1`.
3. With SQLite there is nothing to apply: the next start replaces the triggers.
4. Start Mobius.

If 4.1.0 is started on MySQL without the migrations, it runs and the triggers of 4.0 keep the counters right, but writes to one container do not get faster.

To go back to 4.0, stop Mobius and remove the new triggers before starting the old code. Otherwise each new contentInstance raises `st` twice (MySQL) or is counted twice (SQLite).
```sql
-- MySQL: 4.0 counts in the application again; on lite its next start creates the triggers of 026 again
DROP TRIGGER cin_counter_ins;
DROP TRIGGER cin_counter_del;
DELETE FROM schema_migrations WHERE id IN ('026-cnt-counter-triggers', '028-cin-counter-trigger', '029-counter-triggers-unify');

-- SQLite: the schema file of 4.0 creates its own triggers at the next start
DROP TRIGGER cin_counter_ins;
DROP TRIGGER cin_counter_del;
DELETE FROM schema_migrations WHERE id = '029-counter-triggers-unify';
```

## What's New in 4.0.1

### Periodic jobs
- The retention sweep and the counter reconcile run in a process of their own, which the master starts and keeps running. In 4.0.0 they ran inside the master, where a job that stopped responding stayed stopped until Mobius was restarted as a whole.
- When a job makes no progress for `latchStaleMs` (15 minutes by default), that process exits and the master starts a new one. The workers are not affected. `latchStaleMs` takes `0` (off) or 180000 and above; a smaller value left in `conf.json` is treated as 180000.
- With MySQL this process has a connection pool of its own, so Mobius uses one pool more than before. The value Mobius computes for `max_connections` at start includes it.

### Counter reconcile
- The reconcile after a start and once a day reads the contentInstance index once per container and looks closer only when the stored counters differ. On a database with containers of several hundred thousand entries, the check of those containers no longer runs into its time limit, and a full pass takes less time.

### Upgrading from 4.0.0
1. There is no schema change and no new dependency. Get the code and restart Mobius.
2. From 3.2, follow [Upgrading from 3.2](#upgrading-from-32); the steps are the same.

## What's New in 4.0.0

Mobius 4.0.0 follows oneM2M Release 3 (TS-0001 V3, TS-0004 V3, TS-0009 V3). Responses, result codes and notifications change, so read [Upgrading from 3.2](#upgrading-from-32) before replacing a running server.

### Release 3
- Every response carries `X-M2M-RVI` with the release this CSE follows: the `releaseVersion` key of `conf.json`, default `3`. Requests of any release are accepted, and a request without `X-M2M-RVI` is treated as release 1. The `srv` of the CSEBase lists `1`, `2`, `2a` and `3`.
- The optional attributes Release 3 adds (`daci`; AE `esi`, `mei`, `regs`, `trps`, `scp`, `tren`, `ape`; and those of remoteCSE, accessControlPolicy, contentInstance, locationPolicy, group, node, semanticDescriptor and flexContainer) are stored and returned. Mobius does not act on them.
- multimediaSession is resource type 46 with `soi`, `osd`, `asd` and `sst` (`1` offline, `2` online), and its parent AE needs `scp`.
- A container no longer takes `li` in a create or an update (`400`), as Release 3 defines.
- `rcn=9` (modified attributes) works for create and update. `drt=2` makes a discovery return resource identifiers instead of paths. `-` can stand for the CSEBase name in an address.
- Non-blocking requests: `rt=2` with `X-M2M-RTU` is answered at once with `202` (`1002`), and the result is sent to those addresses as `m2m:rsp`. `rt=1`, and `rt=2` without `X-M2M-RTU`, get `501`.

### Result codes

| Case | 4.0.0 | 3.2 |
|---|---|---|
| Registering an AE-ID that is already registered | `403` / `4117` | `409` / `4106` |
| XML or CBOR request body | `415` / `4015` | `400` / `4000` |
| Creating a resource named `la`, `ol`, `latest` or `oldest` | `405` / `4005` | `400` / `4000` |
| `rt=1` | `501` / `5206` | `405` / `4005` |
| Content-based discovery (`cfs`, `cfq`) | `501` / `5001` | ignored |
| `et` in the past or not a oneM2M timestamp | `400` / `4000` | stored |
| A filter condition that is not a valid number, such as `lim=abc` | `400` / `4000` | ignored |

- A delete is answered without a body. `rcn=1` returns the deleted resource.

### Access control
- The creator of a resource is checked like any other originator: once an accessControlPolicy applies to a resource, its own or inherited, the creator needs an entry in it too. A resource without a policy works as before.
- `acpiAttachPolicy` defaults to `creator`: only the creator or the super-user may attach the first policy to a resource. `open` lets anyone do it.
- `acpi` and `macp` come back as CSE-relative paths (`Mobius/myPolicy`).
- `actw` takes the seven-field schedule entry of TS-0004 with ranges, steps and lists. Six-field entries stored by earlier versions are still read.
- In the admin console, a new policy starts with the AE's own identifier in its first rule, and attaching a policy warns first when it would block an originator that has created resources under that AE.

### Subscriptions and notifications
- `enc` is applied in full: the event types in `net`, the conditions with `fo`, `atr` and `chty`. Deleting the subscribed resource (`net` 2) sends a notification.
- `nct` defaults to `1` (the whole resource). An update notification with `nct` `2` carries only the changed attributes, and `3` carries the address of the resource.
- The release version of a notification is in the `X-M2M-RVI` header (HTTP), in option 271 (CoAP) or in `m2m:rqp` (MQTT), and no longer inside `m2m:sgn`.
- `om` and `md` in `enc` get `501`. `exc`, `bn` and `ln` are stored and returned, but notifications are neither counted nor batched.

### Containers
- Data outside `mni` or `mbs` disappears from retrieves and discovery at once, and the master deletes it afterwards. `cni` and `cbs` count the data that can be read.
- The counters are kept by database triggers, in the same statement that adds or removes a contentInstance.

### Groups
- The member types are checked when `mt` is not mixed, and `csy` decides what happens on a mismatch: the member is dropped, the request is rejected (`400` / `4110`) or the group becomes mixed.
- `/fopt/<relative path>` reaches a child of every member, `la` for example. A fan-out is authorised by `macp`, or by the group's `acpi` when `macp` is empty. Groups that contain each other end with `409` / `4104` instead of looping.

### Performance
- A discovery for new data (`ty=4` with `cra`) reads only the containers that received some.
- The policies of the ancestors are read in one query. A write to a resource without subscriptions no longer queries for them, and request counts are written once a minute instead of on every request.
- The retention sweep finds the containers over their limits through an index.
- Only the worker processes connect to the MQTT broker, and a group request gives its database connection back while it waits for the members.

### Not implemented
- `pollingChannel`, `schedule`, announced resources, flexContainer kinds other than the home device moduleClasses, and forwarding by the CSE-ID of a remote CSE.

### Upgrading from 3.2
1. **Before the upgrade, add the creators to your policies.** For every accessControlPolicy in use, check that `pv` names the AE that created the resources it protects, with every operation it needs. Without it, that AE gets `403` from 4.0.0 on. The ACP test screen of the admin console shows the outcome for one originator and resource.
2. Check the clients for the changes above: the result codes, the empty body of a delete, `rvi` in notifications, the `acpi` format, and receivers of subscriptions with `nct` 2. If a client depends on the old `X-M2M-RVI` value, run `npm run conf -- set releaseVersion 2a`.
3. MySQL 8.0.20 or later is needed. Back up the database.
4. Stop Mobius, get the new code, run `npm install`, and apply the migrations while it is stopped. The `migrations/` folder is kept on the `lite` branch; on `master`, fetch it from there first. A fresh install needs none of this, because both schema files already include them.
   ```bash
   git fetch origin lite
   git restore --source=FETCH_HEAD -- migrations    # only on master
   node tools/migrate.js --check                    # lists what is pending, changes nothing
   node tools/migrate.js --apply
   ```
   - `023-mms-release3` converts multimediaSession to its Release 3 form. The table is rebuilt, which takes time in proportion to the number of multimediaSession resources.
   - `024-release3-attrs` adds the columns of the Release 3 attributes (instant).
   - `025-sub-nct-all-attributes` changes stored subscriptions with `nct` 2 to 1, so that they keep receiving the whole resource. A subscriber that wants only the changed attributes sets `nct` to 2 again.
   - `026-cnt-counter-triggers` creates the two counter triggers (MySQL; SQLite gets them at the next start). Never apply it while an earlier version is running, because both would count. When the server has binary logging on, an account other than root may also need `log_bin_trust_function_creators = 1`.
   - `027-cnt-over-limit-index` adds the index of the retention sweep (MySQL; SQLite gets it at the next start). Writes to the container table wait while it is built.
5. Start Mobius. An installation older than 3.2 follows the same steps, since `--apply` runs everything that is pending, together with the notes of the versions in between.

If 4.0.0 is started without the migrations, it runs, but the Release 3 attributes are rejected with `400` and creating a multimediaSession fails.

To go back to 3.2, stop Mobius and remove the triggers before starting the old code. Otherwise `cni` and `cbs` are counted twice.
```sql
DROP TRIGGER lookup_cin_counter_ins;
DROP TRIGGER lookup_cin_counter_del;
DELETE FROM schema_migrations WHERE id = '026-cnt-counter-triggers';
```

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
- The database backend is chosen by the `db` key in `conf.json` only. A backend argument (`node mobius.js sqlite`, `node mobius.js mysql`) no longer overrides it, and the admin console (`node mobius/manage/server.js`) follows the same key. To switch, run `npm run conf -- set db sqlite` (or `mysql`) and start Mobius again.
- The first-start wizard always asks for the database, whatever arguments are given.

### Upgrading from 3.1.0
1. There is no schema change; restarting on the new code is enough.
2. If you start Mobius with a backend argument, set `db` in `conf.json` to that backend before restarting, because the argument is now ignored.

## What's New in 3.1

### Admin console
- The console runs together with Mobius: the master starts `mobius/manage/server.js` as a child process, starts it again when it dies and stops it when Mobius stops. This used to depend on the key `adminAutoStart`; the management process now always starts and that key is no longer read (see Run, Admin console).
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
- New key `adminAutoStart` (`on` / `off`, default `off`); no longer read.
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

The SQLite backend accepts the same resource types as MySQL and answers the same requests with the same responses: a second AE with an AE-ID that is already registered is rejected, and identifiers, names and labels are matched case-sensitively. An existing SQLite file gains the tables it lacks at its next start. If that file already holds two AEs with the same AE-ID, or two resources with the same short id, the uniqueness indexes are not created until the duplicates are removed; the startup log names the table and what to run.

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
- `admin/` is an operator console that runs as a separate process (since the console portal the master always starts it as the management process, `mobius/manage/server.js`, and the web UI has accounts; see Run, Admin console): expired resources, orphan rows, access control policy review and simulation, batch deletion. It uses the core database facade and the core policy tables. Configuration and process control are deliberately not part of the web UI.

### Removed
- The MQTT, CoAP and WebSocket request bindings (the protocol proxies). HTTP is the only request binding; three years of traffic showed http 124,988,941 / mqtt 32 / coap 0 / ws 0.
- ASN-CSE / MN-CSE modes; the `timeSeries` / `timeSeriesInstance`, `request` and transaction (`tm` / `tr`) resource types; non-blocking requests (`rt=1` / `rt=2` are answered as unsupported); the semantic broker; the AE notification relay; subscription verification requests; WebSocket notification delivery.
- The per-worker resource cache and the legacy database paths.

### Tests
- `npm test` runs 2,674 tests under the Node.js test runner without MySQL. `npm run test:mysql` installs the schema into a scratch database, runs the request-path queries for real and checks their execution plans.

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
requests. The master handles none of them; it starts the workers and restarts any that dies. A
separate child process runs the two periodic jobs, the retention sweep and the counter reconcile. If
a job stops making progress, that process exits and the master starts a new one. The master also
starts the management process, which serves the admin console.

Inside a worker a request always takes the same path. The HTTP binding in `mobius/http/` copies the
request into a plain object, validates the headers, resolves the resource type, finds the target and
parses the body; `security.js` checks it against the access policy; `resource.js` carries out the
operation; and `sql_action.js` builds the statement. The facade in `mobius/db/` then hands that
statement to the adapter for whichever backend is configured, which is why core code never mentions
MySQL or SQLite by name. Every value reaches the database as a binding.

The core never sees an HTTP request or response. It reads the oneM2M request fields (`fr`, `to`,
`pc` and so on) and returns a result or a response code, and only `mobius/http/` turns that into
an HTTP response. The response leaves through `mobius/http/reply.js` and nowhere else, while
`mobius/http/settle.js` guarantees that sending it and returning the database connection each
happen exactly once. Subscription notifications are a separate path: `sgn.js` and `sgn_man.js`
deliver them over HTTP, CoAP or MQTT, depending on the address the subscriber registered.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img src="assets/architecture.svg" alt="Mobius architecture" width="820"/>
</picture>
</div>

## Supported Protocol Bindings

| | Bindings | Notes |
|---|---|---|
| Requests | HTTP | The only request binding. The MQTT, CoAP and WebSocket bindings of 2.x (the `pxy_mqtt`, `pxy_coap` and `pxy_ws` proxies) have been removed, so a client that used one of them has to move to HTTP |
| Notifications | HTTP, CoAP, MQTT | The scheme of the subscription's `nu` decides which one is used (`http://`, `coap://`, `mqtt://`). A `ws://` address is still accepted but nothing is ever delivered to it |
| Serialization | JSON | A request body sent as XML or CBOR is refused with 415, and responses and notifications are always JSON |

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
| [MySQL](https://www.mysql.com/downloads/) | For a large deployment | Version 8.0.20 or later. Carries the installations in the field, up to tens of millions of resources |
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
first start creates it: run `node mobius.js` in an interactive terminal. It asks for the
database, database password, CSE name, CSE-ID, SP-ID, super-user origin and HTTP port, then for
the login and password of the console administrator and whether other computers on the same
network may open the console. It writes the file and then boots. The password of the console
administrator is kept only as a hash, and not in `conf.json`.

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

### Admin console
`node mobius.js` also starts the management process, which serves the admin console on `127.0.0.1:7580`. The console is a web portal with accounts: a user who signs up sees and edits the resources under the AEs linked to the account, and an administrator also gets the operator screens (expired, unconnected and long-unused resources, access control policies, subscriptions, AE and user management). Requests that devices send to the oneM2M API on the HTTP port are judged and answered as before.

The screens are built once with `cd admin/web && npm install && npm run build`. Sign in as the administrator chosen in the setup questions. An installation that did not go through them and has no administrator gets an account `admin` with the password `admin` on its first start. It can sign in only from the server itself (a browser on the server, or `ssh -L 7580:127.0.0.1:7580`), and it has to change its name and password before anything else works.

To open the console from another computer on the same network, answer yes in the setup questions, or run `npm run conf -- set adminLan on` and restart. Mobius prints the address to open at the end of its start-up log, and `npm run status` prints it again. This connection is not encrypted, so turn it on only in a network you trust. Open the console by IP address, `localhost` or the name of the computer; other host names are refused with `403`.

To reach the console from outside that network, put nginx with HTTPS in front of it. The server block, the accounts and the roles are described in [admin/README.md](admin/README.md).

The keys of the console are `adminPort`, `adminHost`, `adminLan`, `adminCseHost`, `adminCsePort`, `adminCsePublicUrl` (the address devices use to reach Mobius, shown in the device guide of the console) and `adminOrigin`. The keys `adminPassword` and `adminAutoStart` are no longer read, and `npm run conf` reports them as unknown. If every administrator forgets the password, reset one on the server with `node tools/console-account.js reset <login>`.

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
