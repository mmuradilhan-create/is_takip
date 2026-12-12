import { meetingItemsOf, openDecisions } from "./meeting-items.js";

const SOURCE_TYPES = new Set(["meeting", "waiting"]);
const CLOSED = new Set(["completed", "cancelled", "transferred"]);

function relation(record) {
  const link = record?.sourceFields?.__followupSource;
  return link && typeof link.recordId === "string" && link.recordId.trim()
    ? link
    : null;
}

function indexRecords(records) {
  if (!Array.isArray(records))
    throw new TypeError("Bağlı aksiyonlar için kayıt listesi gereklidir.");
  const byId = new Map();
  const bySource = new Map();
  for (const record of records) {
    if (!record || typeof record.id !== "string") continue;
    if (byId.has(record.id))
      throw new Error("Tekrarlanan aksiyon kimliği var.");
    byId.set(record.id, record);
    const link = relation(record);
    if (!link) continue;
    if (!bySource.has(link.recordId)) bySource.set(link.recordId, []);
    bySource.get(link.recordId).push(record);
  }
  return { byId, bySource };
}

function directTargets(sourceId, index) {
  // Deleting an origin keeps its marker on historical targets. It no longer
  // defines a live route or constrains a later change of target type.
  if (!index.byId.has(sourceId)) return [];
  const targets = index.bySource.get(sourceId) || [];
  const types = new Set();
  const source = index.byId.get(sourceId);
  for (const target of targets) {
    if (target.id === sourceId)
      throw new Error("Bir aksiyon kendisine bağlanamaz.");
    if (!["daily", "waiting"].includes(target.type))
      throw new Error(
        "Bağlı aksiyonun kayıt türü geçersiz. Önce bağlantıyı düzenle.",
      );
    if (source?.type === "waiting" && target.type !== "daily")
      throw new Error("Bekleyen konuya yalnızca günlük işler bağlanabilir.");
    // A meeting may hold several works and several follow-ups.
    types.add(target.type);
  }
  return targets
    .slice()
    .sort(
      (first, second) =>
        Number(first.type === "waiting") - Number(second.type === "waiting"),
    );
}

function checkPath(sourceId, index) {
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (!index.byId.has(id)) return;
    if (visiting.has(id))
      throw new Error("Aksiyon bağlantıları bir döngü oluşturuyor.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const target of index.bySource.get(id) || []) {
      if (target.id === id)
        throw new Error("Bir aksiyon kendisine bağlanamaz.");
      visit(target.id);
    }
    visiting.delete(id);
    visited.add(id);
    directTargets(id, index);
  }
  visit(sourceId);
}

/** Meetings have one target per route; waiting topics may have several daily steps. */
export function linkedActions(sourceId, records) {
  const index = indexRecords(records);
  checkPath(sourceId, index);
  return directTargets(sourceId, index);
}

/** Typed lookup never substitutes an existing target of the other route. */
export function linkedAction(sourceId, records, type) {
  const targets = linkedActions(sourceId, records);
  if (type !== undefined) {
    if (!["daily", "waiting"].includes(type))
      throw new Error("Geçerli bir aksiyon türü seçin.");
    return targets.find((target) => target.type === type) || null;
  }
  return targets.length === 1 ? targets[0] : null;
}

/** An orphaned historical origin remains metadata, never a new source record. */
export function sourceForTarget(target, records) {
  const link = relation(target);
  if (!link) return null;
  const index = indexRecords(records);
  const source = index.byId.get(link.recordId);
  if (!source || !SOURCE_TYPES.has(source.type)) return null;
  checkPath(source.id, index);
  return source;
}

/**
 * Whether everything a meeting waits for is done: its works closed and every
 * decision done; null when it has no works, so no status of its own.
 */
function meetingDone(source, index) {
  const targets = directTargets(source.id, index);
  if (!targets.length) return null;
  return (
    !openDecisions(source, index.byId).length &&
    targets.every((target) => CLOSED.has(target.status))
  );
}

/** How much of a meeting is done: decisions done and works closed. */
function meetingProgress(source, index) {
  const decisions = meetingItemsOf(source).filter(
    (item) => item.kind === "decision",
  ).length;
  return (
    decisions -
    openDecisions(source, index.byId).length +
    directTargets(source.id, index).filter((target) =>
      CLOSED.has(target.status),
    ).length
  );
}

function projectMeeting(source, index, progressBefore = null) {
  const done = meetingDone(source, index);
  if (done === null) return source;
  // A status chosen by hand stands until something more gets done and that
  // completes everything: it closes the meeting and gives the status back
  // to its works and decisions. A meeting reopened by hand when all was
  // done stays open while notes are added or text is changed.
  if (source.statusByHand) {
    if (!done || source.status === "completed") return source;
    if (
      progressBefore !== null &&
      meetingProgress(source, index) <= progressBefore
    )
      return source;
    const { statusByHand: _byHand, ...rest } = source;
    return { ...rest, status: "completed" };
  }
  const status = done ? "completed" : "in_progress";
  return source.status === status ? source : { ...source, status };
}

/** Read linked status without migrating or rewriting saved meeting context. */
export function resolveActionSource(source, records) {
  if (!source || source.type !== "meeting" || source.statusByHand)
    return source;
  const index = indexRecords(records);
  checkPath(source.id, index);
  return projectMeeting(source, index);
}

function sameRecord(first, second) {
  return first === second || JSON.stringify(first) === JSON.stringify(second);
}

/**
 * Validate affected relationships and persist direct-route lifecycle changes
 * with their source in the same transaction. Unrelated context stays exact.
 */
export function syncActionLinks(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after))
    throw new TypeError(
      "Aksiyon eşitlemesi için iki kayıt listesi gereklidir.",
    );
  const index = indexRecords(after);
  const previous = new Map(before.map((record) => [record.id, record]));
  const changed = new Set();
  for (const record of after)
    if (!sameRecord(previous.get(record.id), record)) changed.add(record.id);
  for (const record of before)
    if (!index.byId.has(record.id)) changed.add(record.id);
  if (!changed.size) return after;

  const validate = new Set();
  const affected = new Set();
  for (const id of changed) {
    const current = index.byId.get(id);
    const beforeRecord = previous.get(id);
    if (index.bySource.has(id)) validate.add(id);
    if (
      current?.type === "meeting" &&
      (beforeRecord?.type !== "meeting" ||
        current.status !== beforeRecord.status ||
        current.decision !== beforeRecord.decision ||
        JSON.stringify(current.meetingItems) !==
          JSON.stringify(beforeRecord.meetingItems))
    )
      affected.add(id);
    const routeChanged =
      !current ||
      !beforeRecord ||
      current.type !== beforeRecord.type ||
      current.status !== beforeRecord.status ||
      relation(current)?.recordId !== relation(beforeRecord)?.recordId;
    for (const record of [current, beforeRecord]) {
      const parentId = relation(record)?.recordId;
      if (parentId) validate.add(parentId);
      if (routeChanged && index.byId.get(parentId)?.type === "meeting")
        affected.add(parentId);
    }
  }

  for (const id of validate) checkPath(id, index);
  let beforeIndex = null;
  const replacements = new Map();
  for (const id of affected) {
    const source = index.byId.get(id);
    if (!source) continue;
    checkPath(id, index);
    // The hand that set this meeting's status in this change is respected.
    const beforeSource = previous.get(id);
    if (
      source.statusByHand &&
      (!beforeSource?.statusByHand || beforeSource.status !== source.status)
    )
      continue;
    let progressBefore = null;
    if (source.statusByHand && beforeSource?.type === "meeting") {
      beforeIndex ??= indexRecords(before);
      if (meetingDone(beforeSource, beforeIndex) === true)
        progressBefore = meetingProgress(beforeSource, beforeIndex);
    }
    const projected = projectMeeting(source, index, progressBefore);
    if (projected !== source) replacements.set(id, projected);
  }
  return replacements.size
    ? after.map((record) => replacements.get(record.id) || record)
    : after;
}
import { createRecord, localDate, validateStore } from "./model.js";
import { normalizeFollowUpDate } from "./waiting-followup.js";

function actionTimestamp(value) {
  if (value instanceof Date) {
    if (!Number.isNaN(value.getTime())) return value.toISOString();
  } else if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number(value.slice(11, 13)) < 24 &&
    Number(value.slice(14, 16)) < 60 &&
    Number(value.slice(17, 19)) < 60
  ) {
    try {
      normalizeFollowUpDate(value.slice(0, 10), "Aksiyon kayıt tarihi");
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    } catch {
      /* An impossible calendar day must not normalize into another date. */
    }
  }
  throw new Error("Aksiyonların kayıt zamanı geçersiz.");
}

function meetingActionContext(records, meetingId, type) {
  if (!["daily", "waiting"].includes(type))
    throw new Error("Bağlantı için geçerli bir takip akışı seç.");
  const index = indexRecords(records);
  const source = index.byId.get(meetingId);
  if (source?.type !== "meeting")
    throw new Error("Bağlantı için toplantı kaydı bulunamadı.");
  checkPath(source.id, index);
  const originId = relation(source)?.recordId;
  if (originId && index.byId.has(originId)) checkPath(originId, index);
  // Validate the complete store without replacing any raw, historical fields
  // with the canonical objects returned by the ordinary store validator.
  validateStore({ version: 1, records });
  return { index, source, targets: directTargets(source.id, index) };
}

/** Read eligible, unowned records; a meeting may gather several per route. */
export function meetingActionCandidates(records, meetingId, type) {
  const { index, source, targets } = meetingActionContext(
    records,
    meetingId,
    type,
  );
  if (CLOSED.has(projectMeeting(source, index).status)) return [];
  return records
    .filter(
      (record) =>
        record.type === type &&
        !CLOSED.has(record.status) &&
        !Object.hasOwn(record.sourceFields || {}, "__followupSource"),
    )
    .sort(
      (first, second) =>
        first.title.localeCompare(second.title, "tr") ||
        first.id.localeCompare(second.id),
    );
}

/** Attach existing work without taking it from another source or editing it. */
export function attachMeetingAction(
  records,
  meetingId,
  targetId,
  type,
  { now = new Date() } = {},
) {
  const { index, source, targets } = meetingActionContext(
    records,
    meetingId,
    type,
  );
  const target = index.byId.get(targetId);
  if (target?.type !== type)
    throw new Error(
      `Bağlantı için ${type === "daily" ? "günlük iş" : "bekleyen konu"} bulunamadı veya türü değişmiş.`,
    );
  if (targets.some((item) => item.id === target.id)) return records;
  if (CLOSED.has(projectMeeting(source, index).status))
    throw new Error("Kapalı toplantıya yeni kayıt bağlanamaz.");
  if (CLOSED.has(target.status))
    throw new Error("Yalnızca açık kayıtlar toplantıya bağlanabilir.");
  if (Object.hasOwn(target.sourceFields || {}, "__followupSource"))
    throw new Error(
      "Bu kayıt zaten bir kaynağa bağlı. Mevcut kaynak bağlantısı korunuyor.",
    );
  const updated = {
    ...target,
    sourceFields: {
      ...target.sourceFields,
      __followupSource: { recordId: source.id, type: "meeting" },
    },
    updatedAt: actionTimestamp(now),
  };
  const result = syncActionLinks(
    records,
    records.map((record) => (record.id === target.id ? updated : record)),
  );
  checkPath(source.id, indexRecords(result));
  validateStore({ version: 1, records: result });
  return result;
}

function waitingWorkContext(records, waitingId, dailyId) {
  const index = indexRecords(records);
  const source = index.byId.get(waitingId);
  if (source?.type !== "waiting")
    throw new Error("Bağlantı için bekleyen konu bulunamadı.");
  const target = index.byId.get(dailyId);
  if (target?.type !== "daily")
    throw new Error("Bağlantı için günlük iş bulunamadı.");
  checkPath(source.id, index);
  return { index, source, target };
}

/** Link an existing daily without changing its goal, lifecycle or saved work. */
export function attachWaitingWork(
  records,
  waitingId,
  dailyId,
  { now = new Date() } = {},
) {
  const { source, target } = waitingWorkContext(records, waitingId, dailyId);
  if (relation(target)?.recordId === source.id) return records;
  if (CLOSED.has(source.status))
    throw new Error("Kapalı bekleyen konuya yeni iş bağlanamaz.");
  if (Object.hasOwn(target.sourceFields || {}, "__followupSource"))
    throw new Error(
      "Bu günlük iş zaten bir kaynağa bağlı. Önce mevcut kaynak bağlantısını kaldır.",
    );
  const updated = {
    ...target,
    sourceFields: {
      ...target.sourceFields,
      __followupSource: { recordId: source.id, type: "waiting" },
    },
    updatedAt: actionTimestamp(now),
  };
  const result = records.map((record) =>
    record.id === target.id ? updated : record,
  );
  checkPath(source.id, indexRecords(result));
  return result;
}

/**
 * Detach one work or follow-up from its meeting. Both records stay; the
 * meeting's derived status follows the links that remain.
 */
export function unlinkMeetingAction(
  records,
  meetingId,
  targetId,
  { now = new Date() } = {},
) {
  const index = indexRecords(records);
  const source = index.byId.get(meetingId);
  if (source?.type !== "meeting")
    throw new Error("Bağlantı için toplantı kaydı bulunamadı.");
  const target = index.byId.get(targetId);
  if (!target) throw new Error("Bağlantısı kaldırılacak kayıt bulunamadı.");
  if (relation(target)?.recordId !== source.id) return records;
  const sourceFields = { ...target.sourceFields };
  delete sourceFields.__followupSource;
  const updated = {
    ...target,
    sourceFields,
    updatedAt: actionTimestamp(now),
  };
  // The decision made into this work is no longer done by it: it counts by
  // its own tick again.
  const items = Array.isArray(source.meetingItems) ? source.meetingItems : null;
  const meeting = items?.some((item) => item?.targetId === target.id)
    ? {
        ...source,
        meetingItems: items.map((item) => {
          if (item?.targetId !== target.id) return item;
          const { targetId: _, ...rest } = item;
          return rest;
        }),
        updatedAt: actionTimestamp(now),
      }
    : source;
  const result = syncActionLinks(
    records,
    records.map((record) =>
      record.id === target.id
        ? updated
        : record.id === source.id
          ? meeting
          : record,
    ),
  );
  checkPath(source.id, indexRecords(result));
  return result;
}

/** Removing a source marker preserves both records, including the last daily step. */
export function unlinkWaitingWork(
  records,
  waitingId,
  dailyId,
  { now = new Date() } = {},
) {
  const { source, target } = waitingWorkContext(records, waitingId, dailyId);
  if (relation(target)?.recordId !== source.id) return records;
  const sourceFields = { ...target.sourceFields };
  delete sourceFields.__followupSource;
  const updated = {
    ...target,
    sourceFields,
    updatedAt: actionTimestamp(now),
  };
  const result = records.map((record) =>
    record.id === target.id ? updated : record,
  );
  checkPath(source.id, indexRecords(result));
  return result;
}

/** Build both routes only on Save; existing routes are reused without edits. */
export function buildMeetingActions(
  records,
  sourceId,
  drafts,
  { now = new Date(), idFactory } = {},
) {
  const existing = linkedActions(sourceId, records);
  const source = records.find((record) => record.id === sourceId);
  if (source?.type !== "meeting")
    throw new Error("Aksiyonlar için toplantı kaydı bulunamadı.");
  const types = ["daily", "waiting"];
  const reusedTypes = existing.map((record) => record.type);
  const createdTypes = types.filter((type) => !reusedTypes.includes(type));
  if (!createdTypes.length)
    return {
      records,
      daily: existing.find((record) => record.type === "daily"),
      waiting: existing.find((record) => record.type === "waiting"),
      createdTypes,
      reusedTypes,
    };
  const timestamp = actionTimestamp(now);
  const sourceDate = localDate(new Date(timestamp));
  const description = [
    source.description,
    source.decision ? `Toplantı kararı: ${source.decision}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const created = createdTypes.map((type) => {
    const draft = drafts?.[type];
    if (!draft || typeof draft !== "object" || Array.isArray(draft))
      throw new Error(
        `${type === "daily" ? "Günlük iş" : "Bekleyen konu"} taslağı gereklidir.`,
      );
    if (Object.hasOwn(draft, "type") && draft.type !== type)
      throw new Error("Aksiyon taslağının kayıt türü geçersiz.");
    if (
      draft.sourceFields != null &&
      (typeof draft.sourceFields !== "object" ||
        Array.isArray(draft.sourceFields))
    )
      throw new Error("Aksiyonun kaynak alanları geçersiz.");
    const id = idFactory === undefined ? draft.id : idFactory(type);
    if (id !== undefined && (typeof id !== "string" || !id.trim()))
      throw new Error("Aksiyon kimliği geçersiz.");
    return createRecord({
      title: source.title,
      priority: "normal",
      dueDate: "",
      nextAction: "",
      description,
      sourceDate,
      owner: "",
      expectedFrom: "",
      status: type === "daily" ? "planned" : "waiting_response",
      ...draft,
      ...(type === "daily" && !Object.hasOwn(draft, "workContext")
        ? { workContext: draft.parentId ? "" : "ad_hoc" }
        : {}),
      ...(id === undefined ? {} : { id }),
      type,
      createdAt: timestamp,
      updatedAt: timestamp,
      sourceFields: {
        ...draft.sourceFields,
        __followupSource: { recordId: source.id, type: "meeting" },
      },
    });
  });
  const result = syncActionLinks(records, [...records, ...created]);
  // Check ordinary goal links too, without replacing canonical legacy objects.
  validateStore({ version: 1, records: result });
  const targets = linkedActions(source.id, result);
  return {
    records: result,
    daily: targets.find((record) => record.type === "daily"),
    waiting: targets.find((record) => record.type === "waiting"),
    createdTypes,
    reusedTypes,
  };
}
