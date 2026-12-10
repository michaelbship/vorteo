import { z } from "zod";
import AsyncStorage from "@/storage/app-storage";
import { readValidatedJson } from "@/storage/validated-storage";
import {
  FormPreferencesSchema,
  StoredFormPreferencesSchema,
  type FormPreferences,
} from "./preferences";

export const CREATE_AGENT_PREFERENCES_STORAGE_KEY = "@paseo:create-agent-preferences";
/**
 * The new-thread account choice lives under its own key. Older app builds parse the main key
 * strictly and discard the whole object, then overwrite it, when it carries a key they don't know.
 */
export const NEW_THREAD_PROVIDER_STORAGE_KEY = "@paseo:new-thread-provider";

export interface CreateAgentPreferenceStorage {
  read(): Promise<unknown>;
  write(preferences: FormPreferences): Promise<void>;
}

type NewThreadFields = Pick<FormPreferences, "newThreadProvider" | "lastSubscriptionProvider">;

/** Tolerant: one unreadable field drops only that field. */
const NewThreadRecordSchema = z.object({
  newThreadProvider: z.enum(["subscription", "overall"]).optional().catch(undefined),
  lastSubscriptionProvider: z.string().optional().catch(undefined),
  /** The main key's `provider` when this record was written. */
  provider: z.string().optional().catch(undefined),
});
type NewThreadRecord = z.infer<typeof NewThreadRecordSchema>;

function splitNewThreadFields(preferences: FormPreferences): {
  main: FormPreferences;
  fields: NewThreadFields;
} {
  const { newThreadProvider, lastSubscriptionProvider, ...main } = preferences;
  const fields: NewThreadFields = {};
  if (newThreadProvider !== undefined) fields.newThreadProvider = newThreadProvider;
  if (lastSubscriptionProvider !== undefined)
    fields.lastSubscriptionProvider = lastSubscriptionProvider;
  return { main, fields };
}

function newThreadRecord(main: FormPreferences, fields: NewThreadFields): NewThreadRecord {
  return { ...fields, ...(main.provider !== undefined ? { provider: main.provider } : {}) };
}

/**
 * The subscription account is kept only while the last account is still the one it was saved
 * beside; an older build may have opened a thread on another account since.
 */
function fieldsFromRecord(record: NewThreadRecord | null, main: FormPreferences): NewThreadFields {
  const fields: NewThreadFields = {};
  if (record?.newThreadProvider) fields.newThreadProvider = record.newThreadProvider;
  if (record?.lastSubscriptionProvider && record.provider === main.provider)
    fields.lastSubscriptionProvider = record.lastSubscriptionProvider;
  return fields;
}

export class AsyncStorageCreateAgentPreferenceStorage implements CreateAgentPreferenceStorage {
  async read(): Promise<unknown> {
    const stored = await readValidatedJson(
      AsyncStorage,
      CREATE_AGENT_PREFERENCES_STORAGE_KEY,
      StoredFormPreferencesSchema,
    );
    const { main, fields: inMain } = splitNewThreadFields(stored ?? {});
    if (Object.keys(inMain).length > 0) {
      // COMPAT(newThreadProviderKey): added 2026-12-09. A pre-release build kept these fields in
      // the main object; move them out at once so a downgrade can still read the main key.
      await this.write({ ...main, ...inMain });
      return { ...main, ...inMain };
    }
    const record = await readValidatedJson(
      AsyncStorage,
      NEW_THREAD_PROVIDER_STORAGE_KEY,
      NewThreadRecordSchema,
    );
    if (stored === null && record === null) return null;
    return { ...main, ...fieldsFromRecord(record, main) };
  }

  async write(preferences: FormPreferences): Promise<void> {
    const result = FormPreferencesSchema.safeParse(preferences);
    if (!result.success) {
      await AsyncStorage.removeItem(CREATE_AGENT_PREFERENCES_STORAGE_KEY);
      return;
    }
    const { main, fields } = splitNewThreadFields(result.data);
    await AsyncStorage.setItem(
      NEW_THREAD_PROVIDER_STORAGE_KEY,
      JSON.stringify(newThreadRecord(main, fields)),
    );
    await AsyncStorage.setItem(CREATE_AGENT_PREFERENCES_STORAGE_KEY, JSON.stringify(main));
  }
}
