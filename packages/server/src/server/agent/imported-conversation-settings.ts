import type {
  AgentModelDefinition,
  ConversationSettings,
  ConversationSettingsReading,
} from "./agent-sdk-types.js";

/** The catalog model an id names, by its id or one of its aliases. Profile switching uses it too. */
export function advertisedModel(
  models: readonly AgentModelDefinition[],
  id: string,
): AgentModelDefinition | undefined {
  return models.find((candidate) => candidate.id === id || candidate.aliases?.includes(id));
}

/** Whether a model offers a reasoning level. */
export function advertisesLevel(model: AgentModelDefinition | undefined, level: string): boolean {
  return model?.thinkingOptions?.some((option) => option.id === level) ?? false;
}

// Provider API ids can carry a release date that the catalog's ids and aliases leave out.
const RELEASE_DATE = /-\d{8}$/;

function recordedModel(
  models: readonly AgentModelDefinition[],
  ids: readonly string[],
): AgentModelDefinition | undefined {
  for (const id of ids) {
    const match =
      advertisedModel(models, id) ?? advertisedModel(models, id.replace(RELEASE_DATE, ""));
    if (match) return match;
  }
  return undefined;
}

/**
 * The recorded settings an import applies. A model applies only when the catalog advertises it,
 * by id, alias, or the id without its release date, trying the most specific recorded id first;
 * otherwise the thread keeps the default model. A level applies only when the model the thread
 * will run offers it.
 */
export function advertisedConversationSettings(
  reading: ConversationSettingsReading,
  models: readonly AgentModelDefinition[],
): ConversationSettings {
  const model = recordedModel(models, reading.modelIds ?? []);
  const running = model ?? models.find((candidate) => candidate.isDefault) ?? models[0];
  const level = reading.thinkingOptionId;
  return {
    ...(model ? { model: model.id } : {}),
    ...(level && advertisesLevel(running, level) ? { thinkingOptionId: level } : {}),
  };
}
