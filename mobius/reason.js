'use strict';
// Reason catalogue: why a result code was produced.
//
// The RSC catalogue (mobius/rsc.js) holds the result codes; each entry here binds a reason key to one of them with a message. Several reasons share one code (BAD_REQUEST alone has dozens).
//
// Keys are 'HTTP status-number', e.g. '400-8'. detail is attached only where the code alone would not tell where the reason came from; it is not sent in the response, reply.respond logs it with console.error. Attaching it to a common reason would fill the error log with normal traffic.

var RSC = require('./rsc').RSC;
var LIMITS = require('./name_limits');   // the numbers in the length messages; change in one place when the schema widens
var NUMERIC = require('./numeric_attrs'); // numeric attribute lists and limits for the 400-73 message

// Key rule: the key prefix is the HTTP status of the code. test/reason-catalog.test.js enforces it.

var REASON = {
    '400-1': { code: RSC.BAD_REQUEST, msg: "X-M2M-RI is none" },
    '400-2': { code: RSC.BAD_REQUEST, msg: "X-M2M-Origin header is Mandatory" },
    '400-3': { code: RSC.BAD_REQUEST, msg: "not supported resource type requested" },
    '400-7': { code: RSC.BAD_REQUEST, msg: "root tag of body does not match a known resource type", detail: 'parse_to_json: rootnm' },
    '400-8': { code: RSC.BAD_REQUEST, msg: "(aa, at, poa, acpi, srt, nu, mid, macp, rels, rqps, srv, csz, osd, asd, " +
                                           "daci, scp, dcse, adri, apri, airi, hael, hsl) attribute should be json array format" },
    '400-9': { code: RSC.BAD_REQUEST, msg: "(lbl) attribute should be json array format" },
    '400-10': { code: RSC.BAD_REQUEST, msg: "(enc.net) attribute should be json array format" },
    '400-12': { code: RSC.BAD_REQUEST, msg: "(pv.acr, pvs.acr) attribute should be json array format" },
    '400-13': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acor, pvs.acr.acor) attribute should be json array format" },
    '400-14': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco, pvs.acr.acco) attribute should be json array format" },
    '400-15': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.acip.ipv4, pvs.acr.acco.acip.ipv4) attribute should be json array format" },
    '400-16': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.acip.ipv6, pvs.acr.acco.acip.ipv6) attribute should be json array format" },
    '400-17': { code: RSC.BAD_REQUEST, msg: "(pv.acr.acco.actw, pvs.acr.acco.actw) attribute should be json array format" },
    '400-18': { code: RSC.BAD_REQUEST, msg: "(uds, cas) attribute should be json array format" },
    // POST without ty in Content-Type.
    '400-19': { code: RSC.BAD_REQUEST, msg: "POST must carry ty in Content-Type", detail: 'check_post_content_type' },
    '400-20': { code: RSC.BAD_REQUEST, msg: "Content-Type header is required", detail: 'check_notification' },
    '400-22': { code: RSC.BAD_REQUEST, msg: "'Not Present' attribute" },
    '400-23': { code: RSC.BAD_REQUEST, msg: ".acr must have values" },
    '400-24': { code: RSC.BAD_REQUEST, msg: "nu must have values" },
    '400-25': { code: RSC.BAD_REQUEST, msg: "attribute is not defined" },
    '400-26': { code: RSC.BAD_REQUEST, msg: "attribute is 'Mandatory' attribute" },
    '400-27': { code: RSC.BAD_REQUEST, msg: "expiration time is in the past" },
    '400-29': { code: RSC.BAD_REQUEST, msg: "mni is a negative value" },
    '400-30': { code: RSC.BAD_REQUEST, msg: "mbs is a negative value" },
    '400-31': { code: RSC.BAD_REQUEST, msg: "mia is a negative value" },
    '400-32': { code: RSC.BAD_REQUEST, msg: "contentInfo(cnf) format does not match" },
    '400-33': { code: RSC.MAX_NUMBER_OF_MEMBER_EXCEEDED, msg: "MAX_NUMBER_OF_MEMBER_EXCEEDED" },
    '400-34': { code: RSC.GROUP_MEMBER_TYPE_INCONSISTENT, msg: "member type is inconsistent with mt and csy is ABANDON_GROUP" },
    '400-35': { code: RSC.BAD_REQUEST, msg: "mgmtDefinition does not match the mgmtObj resource" },
    '400-36': { code: RSC.BAD_REQUEST, msg: "resource type is not supported for create" },
    '400-40': { code: RSC.BAD_REQUEST, msg: "body is empty" },
    '400-42': { code: RSC.BAD_REQUEST, msg: "ty does not match the body" },
    '400-43': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at POST request" },
    '400-44': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at GET request" },
    '400-45': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at PUT request" },
    '400-46': { code: RSC.BAD_REQUEST, msg: "rcn or fu query is not supported at DELETE request" },
    '400-51': { code: RSC.BAD_REQUEST, msg: "requested mgmtObj does not match the body content type" },
    '400-52': { code: RSC.BAD_REQUEST, msg: "resource type is not supported for update" },
    '400-53': { code: RSC.BAD_REQUEST, msg: "this resource of mgmtObj is not supported" },
    '400-54': { code: RSC.BAD_REQUEST, msg: "cdn of flexContainer does not match the fcnt resource" },
    // Content-Type: application/json;ty with no value after ty.
    '400-55': { code: RSC.BAD_REQUEST, msg: "ty parameter of Content-Type has no value" },

    // ACP guards. Invalid ACP values are rejected at write time; msg is static, the offending position goes to detail (the admin console calls acp.validate_privileges directly for it).
    '400-56': { code: RSC.BAD_REQUEST, msg: "privileges must be a JSON object", detail: 'acp: privileges shape' },
    '400-57': { code: RSC.BAD_REQUEST, msg: "acop must be an integer from 0 to 63", detail: 'acp: acop' },
    '400-58': { code: RSC.BAD_REQUEST, msg: "acor entries must be strings", detail: 'acp: acor' },
    '400-59': { code: RSC.BAD_REQUEST, msg: "actw must be a scheduleEntry (sec min hour day month weekday year)", detail: 'acp: actw' },
    '400-60': { code: RSC.BAD_REQUEST, msg: "acip cannot carry both ipv4 and ipv6", detail: 'acp: acip' },
    '400-61': { code: RSC.BAD_REQUEST, msg: "acpi entries must be strings", detail: 'acpi: element type' },
    '400-62': { code: RSC.BAD_REQUEST, msg: "acpi is too long to store (200 characters when serialized)", detail: 'acpi: length' },
    '400-63': { code: RSC.BAD_REQUEST, msg: "acpi refers to an accessControlPolicy that does not exist", detail: 'acpi: dangling' },

    // This CSE handles JSON only; an xml/cbor request body is rejected here (4015 UNSUPPORTED_MEDIA_TYPE, HTTP 415, TS-0004 7.3.2.1). Responses are always JSON regardless of Accept: a browser's default Accept includes application/xml, so rejecting it would fail every request opened in a browser. detail records the format that was sent. The key 400-64 is not reused.
    '415-1': { code: RSC.UNSUPPORTED_MEDIA_TYPE, msg: "only json is supported; send the request body as application/json", detail: 'json_only' },
    // The cty (contentType) filter is not supported. It compares against cin.cnf, which holds only what clients sent (mostly empty) and has no index, so the answer would be wrong and slow. Restoring it requires filling cnf first, then an index, then removing this gate.
    '400-65': { code: RSC.BAD_REQUEST,
                msg: "the cty filter is not supported by this CSE",
                detail: 'cty: unsupported filter' },
    // The body is cut before it is fully received. The actual limit is logged (detail) but not sent in the response.
    '413-1':  { code: RSC.CONTENT_TOO_LARGE, msg: "request body is too large", detail: 'body_limit' },

    '403-1': { code: RSC.AE_NOT_ALLOWED, msg: "AE-ID is not allowed" },
    '403-2': { code: RSC.TARGET_NOT_SUBSCRIBABLE, msg: "this resource type cannot be created under the parent resource" },
    '403-3': { code: RSC.ACCESS_DENIED, msg: "ACCESS DENIED" },
    '403-4': { code: RSC.AE_NOT_ALLOWED, msg: "APP-ID in AE is not allowed" },
    '403-5': { code: RSC.ACCESS_DENIED, msg: "ACCESS DENIED (fanOutPoint)", detail: 'fopt: access check failed' },
    '403-6': { code: RSC.NO_MEMBERS, msg: "memberID in parent group is empty" },
    // The AE-ID is already registered. When the rn is the same, 409-5 (4105) comes first; the AE create branch in resource.js tells them apart.
    '403-7': { code: RSC.ORIGINATOR_HAS_ALREADY_REGISTERED, msg: "aei is already registered", detail: 'create_action: aei duplicate' },
    // osd or asd of a session that is ONLINE (mms sst 2) was updated without setting sst to 1 (OFFLINE); update_resource in resource.js.
    '403-8': { code: RSC.SESSION_IS_ONLINE, msg: "session is online — set sst to 1 (OFFLINE) to change osd or asd" },
    // The parent AE of a new mms has no sessionCapabilities (scp), TS-0004 7.4.56.2.1; mms.build_mms.
    '403-9': { code: RSC.TARGET_HAS_NO_SESSION_CAPABILITY, msg: "parent AE has no sessionCapabilities (scp)" },
    // A remote CSE denied access (4103) to a group member; grp.validate_members.
    '403-10': { code: RSC.RECEIVER_HAS_NO_PRIVILEGE, msg: "no privilege to retrieve the resource type of a remote member" },

    // No detail on purpose: this is the most common 404 in normal operation, and reply.respond logs every reason that has a detail with console.error. Only get_target_url raises it.
    '404-1': { code: RSC.NOT_FOUND, msg: "resource does not exist" },
    '404-3': { code: RSC.NOT_FOUND, msg: "CSEBase was not found" },
    '404-4': { code: RSC.NOT_FOUND, msg: "group resource does not exist" },
    '404-5': { code: RSC.NOT_FOUND, msg: "response did not come from fanOutPoint" },
    // remoteCSE has an empty poa, so there is nowhere to forward to (TS-0009: 5103/404).
    '404-9': { code: RSC.TARGET_NOT_REACHABLE, msg: "remoteCSE has no point of access" },
    // Upstream did not answer during remoteCSE forwarding (connection failure, timeout, body not received).
    '404-10': { code: RSC.TARGET_NOT_REACHABLE, msg: "remoteCSE did not respond" },

    '405-1': { code: RSC.OPERATION_NOT_ALLOWED, msg: "CSEBase can not be created by others" },
    '405-3': { code: RSC.OPERATION_NOT_ALLOWED, msg: "requested resource type is not supported" },
    '405-4': { code: RSC.OPERATION_NOT_ALLOWED, msg: "rt query is not supported" },
    '405-5': { code: RSC.OPERATION_NOT_ALLOWED, msg: "creating this resource is not supported" },
    // The parent container's disr is true: retrieval and deletion of a cin below it (la and ol included) are blocked (mobius/disable_retrieval.js)
    '405-6': { code: RSC.OPERATION_NOT_ALLOWED, msg: "disr attribute is true" },
    '405-7': { code: RSC.OPERATION_NOT_ALLOWED, msg: "Update cin is not supported" },
    '405-8': { code: RSC.OPERATION_NOT_ALLOWED, msg: "req is not supported when put request" },
    '405-9': { code: RSC.OPERATION_NOT_ALLOWED, msg: "csebase is not supported when put request" },
    // la/ol cannot be the target of POST/PUT; unsupported resource.
    '405-13': { code: RSC.OPERATION_NOT_ALLOWED, msg: "can not use post, put method at latest resource" },
    '405-14': { code: RSC.OPERATION_NOT_ALLOWED, msg: "can not use post, put method at oldest resource" },
    '405-15': { code: RSC.OPERATION_NOT_ALLOWED, msg: "requested resource is not supported" },
    // rn is a reserved word (la, ol, latest, oldest).
    '405-16': { code: RSC.OPERATION_NOT_ALLOWED, msg: "resource name can not use that is keyword" },

    '406-1': { code: RSC.NOT_ACCEPTABLE, msg: "can not create cin because mni value is zero" },
    '406-2': { code: RSC.NOT_ACCEPTABLE, msg: "can not create cin because mbs value is zero" },
    '406-3': { code: RSC.NOT_ACCEPTABLE, msg: "cs is exceed mbs" },

    '409-5': { code: RSC.ALREADY_EXISTS, msg: "resource already exists" },
    // Fan-out cycle: this group is already on the path of groups the request came through (x-mobius-fopt-path); run_fanout in app.js.
    '409-7': { code: RSC.GROUP_REQUEST_IDENTIFIER_EXISTS, msg: "group is already on the fanOutPoint path (loop)" },


    '500-1': { code: RSC.INTERNAL_SERVER_ERROR, msg: "database error" },
    '500-2': { code: RSC.SUBSCRIPTION_VERIFICATION_INITIATION_FAILED, msg: "SUBSCRIPTION_VERIFICATION_INITIATION_FAILED" },
    '500-4': { code: RSC.INTERNAL_SERVER_ERROR, msg: "resource could not be created", detail: 'create_action: insert failed' },
    '500-5': { code: RSC.INTERNAL_SERVER_ERROR, msg: "DB Error : No Connection Pool" },
    // Discovery hit the statement time limit. Not a server fault but a request scope the server cannot handle; the same request would fail again, so it is a 4xx and msg says what to narrow. Filters that join cin (sza / szb) can reach this.
    '400-67': { code: RSC.BAD_REQUEST,
                msg: "discovery scope too large — narrow the target path, " +
                     "add a ty filter, or use cra/crb to bound the time range",
                detail: 'search_lookup: statement timeout' },
    // Length limits at creation: this CSE's storage widths for lookup.rn, ri and sri. Messages are built from the constants (mobius/name_limits.js).
    '400-68': { code: RSC.BAD_REQUEST,
                msg: "resource name exceeds " + LIMITS.RN_MAX + " characters (this CSE stores names up to " + LIMITS.RN_MAX + ")" },
    '400-69': { code: RSC.BAD_REQUEST,
                msg: "resource path exceeds " + LIMITS.PATH_MAX + " characters (this CSE stores structured paths up to " +
                     LIMITS.PATH_MAX + " — the tree is too deep or the names too long)" },
    '400-70': { code: RSC.BAD_REQUEST,
                msg: "AE-ID exceeds " + LIMITS.ID_MAX + " characters (this CSE stores identifiers up to " + LIMITS.ID_MAX + ")" },
    // The creator of the resource to create (cr = X-M2M-Origin) is longer than the cr column (45 in every table); see mobius/name_limits.js.
    '400-75': { code: RSC.BAD_REQUEST,
                msg: "originator (X-M2M-Origin) exceeds " + LIMITS.CREATOR_MAX + " characters " +
                     "(this CSE stores the creator of a resource up to " + LIMITS.CREATOR_MAX + ")" },
    // A list attribute (lbl, nu, mid, poa, enc.net ...) has a null entry. Rejected at the entry (parse_body_format in app.js), since notification sending and address resolution read those entries as strings.
    '400-71': { code: RSC.BAD_REQUEST, msg: "list attribute must not contain null entries" },
    // In an update, null means "delete this attribute" (oneM2M). A mandatory attribute (create_m_attr_list) cannot be deleted; see resource.js null_on_update.
    '400-72': { code: RSC.BAD_REQUEST, msg: "mandatory attribute can not be deleted" },
    // A numeric attribute holds something other than a non-negative integer; checked at the entry (parse_body_format in app.js) by mobius/numeric_attrs.js.
    '400-73': { code: RSC.BAD_REQUEST,
                msg: "numeric attribute (" + NUMERIC.NUMERIC.join(', ') + ") must be a non-negative integer " +
                     "no larger than " + NUMERIC.MAX_SAFE + " (mia: " + NUMERIC.LIMIT.mia + ")" },
    // A value wider than its storage column; checked at the entry by name_limits.check_stored. Like 400-68 to 400-70, the message names it as this CSE's storage limit.
    '400-74': { code: RSC.BAD_REQUEST,
                msg: "attribute value exceeds what this CSE stores (characters, lists counted as JSON text: " +
                     LIMITS.stored_summary() + ")" },
    // A boolean attribute holds something other than true or false; checked at the entry by numeric_attrs.BOOLEAN.
    '400-76': { code: RSC.BAD_REQUEST,
                msg: "boolean attribute (" + NUMERIC.BOOLEAN.join(', ') + ") must be true or false" },
    // An object or array where a string is required: ae/csr nl (nodeLink, one URI), or, mei, egid, aid, nfu, soi, rn to cnd, and the entries of string lists such as ae csz (MIME types), nu, poa and mid;
    // checked at the entry (STRING_ATTRS and STRING_LIST_ATTRS in mobius/http/request_body.js). Stored, such a value would throw where it is read as an address, turned into a string or split, and end the worker. A csz that is not a list is 400-8.
    '400-77': { code: RSC.BAD_REQUEST, msg: "(nl, soi, or, mei, egid, aid, nfu, rn, cnf, gpi, su, gn, api, apn, cb, csi, tri, lou, lot, " +
                                            "lor, lon, ni, hcl, mgca, dcrp, dsp, soe, cnd) attribute and (nu, poa, mid, csz, osd, asd, daci, scp, dcse, adri, " +
                                            "apri, airi, hael, hsl) entries should be strings" },
    // Something other than an object in a complex attribute (esi, ape, spty, nar, conr); checked at the entry (OBJECT_ATTRS in app.js). The inside is not looked at, because these are stored and returned only.
    '400-79': { code: RSC.BAD_REQUEST, msg: "(esi, ape, spty, nar, conr) attribute should be a json object" },
    // A real-valued attribute (hd_tempe curT0) holds something other than a finite number; checked at the entry by numeric_attrs.FLOAT. 400-73 means a non-negative integer and cannot hold a temperature, hence a separate reason.
    '400-78': { code: RSC.BAD_REQUEST,
                msg: "numeric attribute (" + NUMERIC.FLOAT.join(', ') + ") must be a finite number " +
                     "(no longer than " + NUMERIC.FLOAT_MAX_LEN + " characters as text)" },
    // et (expirationTime) is not an m2m:timestamp (TS-0004 6.3.3); mobius/et_rules.js.
    '400-80': { code: RSC.BAD_REQUEST, msg: "expirationTime must be a timestamp YYYYMMDDThhmmss (optionally ,ffffff)" },
    // enc (eventNotificationCriteria) and nct of a subscription; mobius/sub_enc.js. An enc without net is accepted and means net 1 (TS-0004 7.5.1.2.2).
    '400-82': { code: RSC.BAD_REQUEST, msg: "(enc) attribute should be a json object" },
    '400-83': { code: RSC.BAD_REQUEST,
                msg: "(enc) condition has an invalid value — net 1~8, crb/cra/ms/us/exb/exa timestamps, sts/szb >= 1, " +
                     "stb/sza >= 0, atr a list of attribute names, chty a list of resource types, fo 1 or 2" },
    // Blocking_Update (7) can not be set by an update (TS-0004 7.4.8.2.3 Recv-6.4).
    '400-84': { code: RSC.BAD_REQUEST, msg: "(enc.net) Blocking_Update (7) can not be set by an update" },
    // chty names a type that can not be a child of the subscribed resource (TS-0004 7.4.8.2.1, 7.4.8.2.3 Recv-6.5); the table is mobius/child_types.js.
    '400-85': { code: RSC.BAD_REQUEST, msg: "(enc.chty) contains a type that can not be a child of the subscribed-to resource" },
    // nct is 1 to 4, and the accepted value depends on net (TS-0001 V3.22 table 9.6.8-4).
    '400-86': { code: RSC.BAD_REQUEST,
                msg: "(nct) must be 1, 2, 3, or 4 and fit (enc.net) — notificationEventType 6 only with 4 (Trigger Payload), " +
                     "7 only with 2 (modified attributes), 4 only with notificationEventType 6" },
    // Numeric conditions of filterCriteria (TS-0004 6.3.5.8, mobius/filter_criteria.js). ofst 0 is accepted.
    '400-87': { code: RSC.BAD_REQUEST,
                msg: "filter criteria has an invalid value — sts/szb/lvl integers >= 1, stb/sza/lim/ofst integers >= 0" },
    // net 6 (AE trigger) and net 7 (Blocking_Update) of a subscription are used alone (TS-0001 V3.22 tables 9.6.8-3 and 9.6.8-4, mobius/sub_enc.js).
    '400-88': { code: RSC.BAD_REQUEST,
                msg: "(enc.net) notificationEventType 6 and 7 can not be combined with other values" },
    // A nu or poa that cannot be read as an address (readable in mobius/poa.js), such as 'http://[abc' or port 99999. Stored, it would throw when a
    // notification or a forward to a remote CSE reads it, and end the worker.
    '400-89': { code: RSC.BAD_REQUEST, msg: "(nu, poa) entries should be readable as an address (host, port up to 65535)" },
    // Shape of ACP acip (acp.validate_privileges). When acip is not an object, has a name other than ipv4 and ipv6, or one of them is null, '' or false
    // (other values are caught by 400-15 and 400-16 first), the evaluation cannot read it and an ACP meant to lock opens. An entry such as {"toString":1}
    // throws in the comparison, and retrieving a resource with that ACP is 500.
    // An unreadable range ('10.0.0.0/33') is refused here too: it would match no address and block those it was meant to allow (mobius/ip_range.js).
    '400-90': { code: RSC.BAD_REQUEST,
                msg: "acip must be an object with only ipv4 or ipv6, a list of address strings or ranges such as 10.0.0.0/8" },
    // An ACP rule or an acco entry has a name that is not in the standard (TS-0004 table 6.3.5.27-1, acp.validate_privileges). The evaluation
    // reads that condition as absent, so an ACP meant to lock would open.
    '400-91': { code: RSC.BAD_REQUEST,
                msg: "acr entries may only have acor, acop, acco, acod, acaf, and acco entries only actw, acip, aclr" },
    // Upstream (remote CSE or AE) returned a non-JSON body. This CSE only emits JSON, so the body is not relayed; detail records the received content type.
    '500-7': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "upstream returned a body this CSE cannot relay",
               detail: 'relay: non-json content-type' },
    // The result object (out) handed to the settler is malformed: unknown rsc name or shape, or body assembly threw. A programming error in the producer, confined to a 500 for this request; details are in the [settle] log.
    '500-8': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "internal error",
               detail: 'settle.done: bad result object' },
    // The last step of a route passed on with next() instead of answering (mobius/http/step_runner.js): a programming error in the step array.
    // Left alone the request would hang with its connection held, so it ends with 500.
    '500-9': { code: RSC.INTERNAL_SERVER_ERROR,
               msg: "internal error: request was not answered",
               detail: 'step_runner: last step passed on' },
    // The message does not name a backend: the reason is that the configured adapter declares supportedResourceTypes and the requested type is not in it.
    '501-2': { code: RSC.NOT_IMPLEMENTED,
               msg: "this resource type is not supported by the configured storage backend" },
    // remoteCSE forwarding with a scheme this CSE does not implement.
    '501-3': { code: RSC.NOT_IMPLEMENTED, msg: "forwarding with mqtt is not supported" },
    '501-4': { code: RSC.NOT_IMPLEMENTED, msg: "protocol in poa of csr is not supported" },
    // rt=1 (nonBlockingRequestSynch): the standard's answer of a CSE without <request> (TS-0004 7.3.2.2).
    '501-5': { code: RSC.NON_BLOCKING_SYNCH_REQUEST_NOT_SUPPORTED, msg: "non-blocking synchronous request (rt=1) is not supported" },
    // Content-based discovery conditions (cfs, cfq): a CSE that does not support them answers NOT_IMPLEMENTED (TS-0004 7.3.3.17.13.2). presearch_action in resource.js stops them before the DB.
    '501-6': { code: RSC.NOT_IMPLEMENTED, msg: "content-based discovery (cfs, cfq) is not supported" },
    // rt=2 without X-M2M-RTU. The standard sends the result to the Originator (TS-0004 7.5.1.2.5); this CSE sends it only to the addresses in X-M2M-RTU. accept_nonblocking in app.js answers this.
    '501-7': { code: RSC.NOT_IMPLEMENTED, msg: "non-blocking asynchronous request (rt=2) without X-M2M-RTU is not supported" },
    // om (operationMonitor) and md (missingData) of a subscription enc are not accepted: if they were stored, the subscriber would wait for notifications that never come. mobius/sub_enc.js.
    '501-8': { code: RSC.NOT_IMPLEMENTED, msg: "(enc) operationMonitor (om) and missingData (md) are not supported" }
};

// Builds the { key: [status, rsc, msg] } table shape used by app.js callers. status is a string.
function toLegacyTable() {
    var out = {};
    Object.keys(REASON).forEach(function (k) {
        var r = REASON[k];
        out[k] = [String(r.code.http), r.code.rsc, r.msg];
    });
    return out;
}

// Returns one reason, or null when the key is unknown (the caller decides).
function get(key) {
    return Object.prototype.hasOwnProperty.call(REASON, key) ? REASON[key] : null;
}

// Self-check run once at boot. Returns the list of problems (empty when fine). Only in-memory invariants; filesystem-wide checks belong to test/reason-catalog.test.js.
function selfCheck() {
    var problems = require('./rsc').assertComplete();
    var catalog = require('./rsc').RSC;

    var byMsg = {};
    Object.keys(REASON).forEach(function (k) {
        var r = REASON[k];

        // code must be an actual catalogue entry
        var known = false;
        for (var c in catalog) {
            if (Object.prototype.hasOwnProperty.call(catalog, c) && catalog[c] === r.code) {
                known = true;
                break;
            }
        }
        if (!known) { problems.push(k + ': code 가 RSC 카탈로그 항목이 아니다'); }

        if (typeof r.msg !== 'string' || r.msg === '') {
            problems.push(k + ': msg 가 비었거나 문자열이 아니다');
        }
        else {
            // The result code prefix is carried by rsc; the message must not repeat it.
            if (/^[A-Z_ ]{3,}:/.test(r.msg)) { problems.push(k + ': 문구에 접두어가 있다 — ' + r.msg); }
            // Internal identifiers must not reach the client; they belong in detail.
            if (/\[[A-Za-z_.]+\]/.test(r.msg) || /\([a-z]+_[a-z_]+\)/.test(r.msg)) {
                problems.push(k + ': 문구에 내부 식별자가 있다 — ' + r.msg);
            }
            if (!byMsg[r.msg]) { byMsg[r.msg] = []; }
            byMsg[r.msg].push(k);
        }

        if (r.detail !== undefined && typeof r.detail !== 'string') {
            problems.push(k + ': detail 이 문자열이 아니다');
        }
    });

    Object.keys(byMsg).forEach(function (m) {
        if (byMsg[m].length > 1) {
            problems.push('같은 문구를 쓰는 사유가 여럿이다: ' + byMsg[m].join(', ') + ' — ' + m);
        }
    });

    return problems;
}

// Logs the self-check result. Problems never stop the boot. Called once in the cluster primary.
function reportSelfCheck() {
    var problems = selfCheck();
    if (problems.length === 0) {
        console.log('[reason] 자체 점검 통과 — 사유 ' + Object.keys(REASON).length + '개');
        return 0;
    }
    console.error('[reason] 자체 점검에서 문제 ' + problems.length + '건 (기동은 계속한다)');
    problems.forEach(function (p) { console.error('  - ' + p); });
    return problems.length;
}

module.exports = {
    REASON: REASON,
    toLegacyTable: toLegacyTable,
    get: get,
    selfCheck: selfCheck,
    reportSelfCheck: reportSelfCheck
};
