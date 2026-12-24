import * as logger from "@loglane/core/logger";

// Each part of a key, lowercased, must equal one of these. A camelCase name lowercases to the joined
// form, so `clientSecret` matches `clientsecret`. Names that OpenTelemetry uses for ordinary data,
// such as `session` in `session.id`, stay out so they keep grouping events.
const scrubbables = new Set([
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "secret",
  "client_secret",
  "client-secret",
  "clientsecret",
  "secret_key",
  "secret-key",
  "secretkey",
  "secret_access_key",
  "secretaccesskey",
  "aws_secret_access_key",
  "private_key",
  "private-key",
  "privatekey",
  "api_key",
  "api-key",
  "apikey",
  "x-api-key",
  "access_key",
  "accesskey",
  "token",
  "access_token",
  "access-token",
  "accesstoken",
  "refresh_token",
  "refresh-token",
  "refreshtoken",
  "id_token",
  "idtoken",
  "auth_token",
  "auth-token",
  "authtoken",
  "x-auth-token",
  "x-access-token",
  "session_token",
  "sessiontoken",
  "bearer",
  "jwt",
  "csrf_token",
  "csrftoken",
  "x-csrf-token",
  "x-xsrf-token",
  "auth",
  "authorization",
  "proxy-authorization",
  "authorizer",
  "credentials",
  "creds",
  "cookie",
  "cookies",
  "set-cookie",
  "connection_string",
  "connectionstring",
  "database_url",
  "databaseurl",
  "dsn",
  "ssn",
  "card_number",
  "cardnumber",
  "credit_card",
  "creditcard",
  "cvv",
  "cvc",
  "sourceip",
  "clientip",
]);

/** Whether one part of a key (`password`, `access_token`) names a secret. */
export const isBlockedName = (name: string): boolean => scrubbables.has(name.toLowerCase());

// `enabled` is the dataset's scrubbing switch: a dataset with scrubbing off keeps these values as sent.
export function obfuscateBlockedField(parsed: Record<string, string | number | boolean>, enabled = true): { [a: string]: string | number | boolean } {
  if (!enabled) return parsed;
  try {
    const allKeys = Object.keys(parsed);
    for (const fullKey of allKeys) {
      const value = parsed[fullKey];
      if (value === null || value === undefined) continue;
      if (fullKey.split(".").some((key) => scrubbables.has(key.toLocaleLowerCase()))) parsed[fullKey] = generateStars(value.toString().length);
    }
    return parsed;
  } catch (error) {
    logger.error("There was a massive problem removing the blocked fields from a message", { error });
    throw error;
  }
}

const stars = "*".repeat(16);
function generateStars(len: number) {
  return stars.slice(0, len);
}
