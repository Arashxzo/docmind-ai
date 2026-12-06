#!/bin/sh
set -eu

node --input-type=module -e '
const errors = [];
const required = [
  "DATABASE_URL",
  "APP_URL",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
];

for (const name of required) {
  if (!process.env[name]?.trim()) errors.push(`Required environment variable ${name} is missing.`);
}

if (process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length < 32) {
  errors.push("BETTER_AUTH_SECRET must contain at least 32 characters.");
}

const encryptionKey = process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY;
if (encryptionKey && encryptionKey.length < 32) {
  errors.push("CREDENTIAL_ENCRYPTION_KEY must contain at least 32 characters when set.");
}

if (!/^(postgres|postgresql):\/\//.test(process.env.DATABASE_URL || "")) {
  errors.push("DATABASE_URL must be a PostgreSQL connection URL.");
}

for (const name of ["APP_URL", "BETTER_AUTH_URL", "S3_ENDPOINT"]) {
  try {
    const url = new URL(process.env[name]);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
  } catch {
    errors.push(`${name} must be a valid http:// or https:// URL.`);
  }
}

const groups = {
  embedding: [
    "EMBEDDING_PROVIDER",
    "EMBEDDING_BASE_URL",
    "EMBEDDING_API_KEY",
    "EMBEDDING_MODEL",
    "EMBEDDING_DIMENSIONS",
  ],
  chat: ["CHAT_PROVIDER", "CHAT_BASE_URL", "CHAT_API_KEY", "CHAT_MODEL"],
  OCR: ["OCR_PROVIDER", "OCR_BASE_URL", "OCR_API_KEY"],
};

for (const [name, variables] of Object.entries(groups)) {
  const configured = variables.filter((variable) => process.env[variable]?.trim());
  if (configured.length > 0 && configured.length < variables.length) {
    const missing = variables.filter((variable) => !process.env[variable]?.trim());
    errors.push(`Incomplete ${name} provider configuration; missing: ${missing.join(", ")}.`);
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
'

node --input-type=module -e '
const healthUrl = new URL("/health", process.env.S3_ENDPOINT);
for (let attempt = 0; attempt < 30; attempt += 1) {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
    if (response.ok) process.exit(0);
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
console.error(`RustFS did not become ready at ${healthUrl.origin}/health.`);
process.exit(1);
'

npm run db:migrate
exec npm start
