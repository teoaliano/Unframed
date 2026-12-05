import * as Schema from "effect/Schema";

export const ActivityEvent = Schema.Struct({
  at: Schema.String,
  kind: Schema.String,
  project: Schema.optionalKey(Schema.String),
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type ActivityEvent = typeof ActivityEvent.Type;

export const ActivityRecord = Schema.Struct({
  window: Schema.String,
  events: Schema.Array(ActivityEvent),
});
export type ActivityRecord = typeof ActivityRecord.Type;
