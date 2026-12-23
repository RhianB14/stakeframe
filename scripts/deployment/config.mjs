import assert from 'node:assert/strict';

const digest = /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
export function assertDeploymentConfig(
  config,
  {
    rehearsal = false,
    integrations = false,
    tavily = false,
    automatic = false,
    operations = false,
    ocr = false,
  } = {},
) {
  assert.ok(integrations || (!tavily && !automatic && !operations), 'INTEGRATIONS_REQUIRED');
  assert.ok(!ocr || integrations, 'OCR_REQUIRES_INTEGRATIONS');
  const services = config.services;
  const expectedServices = ['api', 'migrate', 'postgres', 'web', 'worker'];
  if (operations) expectedServices.push('operations');
  if (rehearsal) expectedServices.push('pebble');
  assert.deepEqual(Object.keys(services).sort(), expectedServices.sort());
  for (const [name, service] of Object.entries(services)) {
    assert.ok(
      digest.test(service.image) || (rehearsal && imageId.test(service.image)),
      'IMMUTABLE_IMAGE_REQUIRED',
    );
    assert.ok(
      !service.build && !service.privileged && !service.network_mode,
      'SERVICE_ISOLATION_REQUIRED',
    );
    assert.ok(service.security_opt.includes('no-new-privileges:true'));
    if (name !== 'web') assert.equal(service.ports, undefined, 'PRIVATE_SERVICE_PORT_REFUSED');
    if (name !== 'postgres') {
      assert.equal(service.read_only, true);
      assert.ok(service.cap_drop.includes('ALL'));
    }
  }
  assert.equal(config.networks.backend.internal, true);
  if (rehearsal) {
    assert.deepEqual(Object.keys(services.pebble.networks), ['rehearsal-acme']);
    assert.deepEqual(Object.keys(services.web.networks).sort(), [
      'backend',
      'frontend',
      'rehearsal-acme',
    ]);
    assert.equal(config.networks['rehearsal-acme'].internal, true);
  }
  assert.deepEqual(Object.keys(services.postgres.networks), ['backend']);
  assert.deepEqual(
    Object.keys(services.worker.networks).sort(),
    integrations ? ['backend', 'provider-egress'] : ['backend'],
  );
  assert.deepEqual(Object.keys(services.migrate.networks), ['backend']);
  for (const name of ['api', 'worker', 'migrate', ...(operations ? ['operations'] : [])]) {
    const environment = services[name].environment;
    assert.equal(environment.STAKEFRAME_RUNTIME, 'production');
    assert.equal(environment.NODE_ENV, 'production');
    assert.equal(environment.DB_PASSWORD_FILE, '/run/secrets/db_password');
    for (const key of [
      'DATABASE_URL',
      'DB_PASSWORD',
      'BETTER_AUTH_SECRET',
      'GOOGLE_CLIENT_SECRET',
      'OPENROUTER_API_KEY',
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_OWNER_USER_ID',
      'TELEGRAM_OWNER_CHAT_ID',
      'R2_ATTACHMENTS_ACCESS_KEY_ID',
      'R2_ATTACHMENTS_SECRET_ACCESS_KEY',
      'TAVILY_API_KEY',
      'RESTIC_PASSWORD',
      'R2_BACKUP_ACCESS_KEY_ID',
      'R2_BACKUP_SECRET_ACCESS_KEY',
      'B2_BACKUP_ACCOUNT_ID',
      'B2_BACKUP_APPLICATION_KEY',
      'MONITOR_TOKEN',
      'BETTER_STACK_SOURCE_TOKEN',
    ])
      assert.equal(environment[key], undefined, 'PLAINTEXT_SECRET_REFUSED');
  }
  const expectedSecrets = {
    postgres: ['postgres_password', 'db_password'],
    migrate: ['db_password'],
    api: ['db_password', 'auth_secret', 'google_client_secret'],
    worker: ['db_password'],
    web: [],
  };
  const worker = services.worker.environment;
  if (operations) {
    const ops = services.operations;
    assert.deepEqual(ops.profiles, ['operations']);
    assert.deepEqual(Object.keys(ops.networks).sort(), ['backend', 'backup-egress']);
    assert.ok(config.networks['backup-egress'] && !config.networks['backup-egress'].internal);
    assert.equal(ops.environment.BACKUP_CONFIRM, 'production-with-retention');
    assert.equal(ops.environment.OPS_REHEARSAL, undefined);
    assert.equal(ops.environment.RESTIC_REPOSITORY, undefined);
    assert.equal(ops.environment.RESTIC_PASSWORD_FILE, '/run/secrets/recovery_key');
    assert.equal(ops.environment.R2_BACKUP_ACCESS_KEY_ID_FILE, '/run/secrets/r2_backup_access_key');
    assert.equal(
      ops.environment.R2_BACKUP_SECRET_ACCESS_KEY_FILE,
      '/run/secrets/r2_backup_secret_key',
    );
    assert.match(ops.environment.R2_BACKUP_ACCOUNT_ID, /^[a-f0-9]{32}$/);
    assert.match(ops.environment.R2_BACKUP_BUCKET, /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/);
    assert.notEqual(ops.environment.R2_BACKUP_BUCKET, ops.environment.R2_ATTACHMENTS_BUCKET);
    assert.match(ops.environment.B2_BACKUP_BUCKET, /^[a-z0-9][a-z0-9-]{4,61}[a-z0-9]$/);
    assert.equal(ops.environment.B2_BACKUP_ACCOUNT_ID_FILE, '/run/secrets/b2_backup_account_id');
    assert.equal(
      ops.environment.B2_BACKUP_APPLICATION_KEY_FILE,
      '/run/secrets/b2_backup_application_key',
    );
    assert.equal(ops.environment.R2_ATTACHMENTS_ENABLED, 'true');
    for (const key of [
      'R2_ACCOUNT_ID',
      'R2_ATTACHMENTS_BUCKET',
      'R2_ATTACHMENTS_ACCESS_KEY_ID_FILE',
      'R2_ATTACHMENTS_SECRET_ACCESS_KEY_FILE',
    ])
      assert.equal(ops.environment[key], services.api.environment[key]);
    assert.ok(ops.tmpfs.includes('/tmp:size=256m,mode=1777'), 'OPS_RESTIC_TMPFS');
    assert.ok(ops.tmpfs.some((mount) => mount === '/work:size=4g,uid=1000,gid=1000,mode=0700'));
    assert.equal(String(ops.mem_limit), '5368709120');
    assert.equal(ops.volumes.length, 1);
    assert.equal(ops.volumes[0].type, 'volume');
    assert.equal(ops.volumes[0].source, 'operations-status');
    assert.equal(ops.volumes[0].target, '/status');
    assert.ok(config.volumes['operations-status']);
    assert.equal(config.volumes['operations-status'].driver, 'local');
    assert.deepEqual(config.volumes['operations-status'].driver_opts, {
      type: 'none',
      o: 'bind',
      device: '/var/lib/stakeframe/operations-status',
    });
    assert.equal(services.api.environment.MONITORING_ENABLED, 'true');
    assert.equal(worker.MONITORING_ENABLED, 'true');
    assert.equal(services.api.environment.MONITOR_TOKEN_FILE, '/run/secrets/monitor_token');
    expectedSecrets.api.push('monitor_token');
    expectedSecrets.operations = [
      'db_password',
      'recovery_key',
      'r2_backup_access_key',
      'r2_backup_secret_key',
      'b2_backup_account_id',
      'b2_backup_application_key',
      'r2_reader_access_key',
      'r2_reader_secret_key',
    ];
  } else {
    assert.equal(services.api.environment.MONITORING_ENABLED, undefined);
    assert.equal(worker.MONITORING_ENABLED, undefined);
  }
  if (integrations) {
    assert.ok(config.networks['provider-egress'] && !config.networks['provider-egress'].internal);
    for (const [name, value] of Object.entries({
      AI_ENABLED: 'true',
      AI_PROVIDER: 'openrouter',
      OPENROUTER_MODEL: 'google/gemini-3.8-flash',
      OPENROUTER_ALLOW_FALLBACKS: 'true',
      OPENROUTER_MAX_OUTPUT_TOKENS: '4096',
      OPENROUTER_REASONING_EFFORT: 'disabled',
      OPENROUTER_TIMEOUT_MS: '60000',
      AZURE_VISION_ENABLED: ocr ? 'true' : 'false',
      TELEGRAM_ENABLED: 'true',
    }))
      assert.equal(worker[name], value, 'INTEGRATION_POLICY_REQUIRED');
    assert.ok(
      typeof worker.TELEGRAM_MINIAPP_URL === 'string' &&
        /^https:\/\/[^\s@?#]+(?:\/[^\s?#]*)?$/.test(worker.TELEGRAM_MINIAPP_URL),
      'TELEGRAM_MINIAPP_URL_REQUIRED',
    );
    if (ocr) {
      for (const [name, value] of Object.entries({
        GOOGLE_VISION_ENABLED: 'true',
        OCR_MODE: 'failover',
        OCR_PRIMARY_PROVIDER: 'azure',
        OCR_FALLBACK_PROVIDER: 'google',
        GOOGLE_VISION_ENDPOINT: 'https://vision.googleapis.com',
        AZURE_VISION_TIMEOUT_MS: '30000',
        GOOGLE_VISION_TIMEOUT_MS: '30000',
      }))
        assert.equal(worker[name], value, 'OCR_POLICY_REQUIRED');
      assert.match(
        worker.AZURE_VISION_ENDPOINT ?? '',
        /^https:\/\/[^\s@?#]+$/,
        'OCR_ENDPOINT_REQUIRED',
      );
      assert.ok(
        !String(worker.AZURE_VISION_ENDPOINT).endsWith('.localhost'),
        'OCR_ENDPOINT_REQUIRED',
      );
      for (const [name, secret] of Object.entries({
        AZURE_VISION_API_KEY: 'azure_vision_api_key',
        GOOGLE_VISION_API_KEY: 'google_vision_api_key',
      })) {
        assert.equal(worker[`${name}_FILE`], `/run/secrets/${secret}`);
        expectedSecrets.worker.push(secret);
      }
    }
    for (const [name, secret] of Object.entries({
      OPENROUTER_API_KEY: 'openrouter_api_key',
      TELEGRAM_BOT_TOKEN: 'telegram_bot_token',
      TELEGRAM_OWNER_USER_ID: 'telegram_owner_user_id',
      TELEGRAM_OWNER_CHAT_ID: 'telegram_owner_chat_id',
    })) {
      assert.equal(worker[`${name}_FILE`], `/run/secrets/${secret}`);
      expectedSecrets.worker.push(secret);
    }
    for (const [service, scope] of [
      ['api', 'reader'],
      ['worker', 'writer'],
    ]) {
      const env = services[service].environment;
      assert.equal(env.R2_ATTACHMENTS_ENABLED, 'true');
      assert.match(env.R2_ACCOUNT_ID, /^[a-f0-9]{32}$/);
      assert.match(env.R2_ATTACHMENTS_BUCKET, /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/);
      assert.equal(env.R2_ATTACHMENTS_ACCESS_KEY_ID_FILE, `/run/secrets/r2_${scope}_access_key`);
      assert.equal(
        env.R2_ATTACHMENTS_SECRET_ACCESS_KEY_FILE,
        `/run/secrets/r2_${scope}_secret_key`,
      );
      expectedSecrets[service].push(`r2_${scope}_access_key`, `r2_${scope}_secret_key`);
      assert.equal(env.THESPORTSDB_ENABLED, 'true');
      assert.equal(env.TAVILY_ENABLED, tavily ? 'true' : undefined);
    }
    for (const [name, secret] of Object.entries({
      TELEGRAM_BOT_TOKEN: 'telegram_bot_token',
      TELEGRAM_OWNER_USER_ID: 'telegram_owner_user_id',
    })) {
      assert.equal(
        services.api.environment[`${name}_FILE`],
        `/run/secrets/${secret}`,
        'TELEGRAM_MINIAPP_AUTH_SECRET_REQUIRED',
      );
      expectedSecrets.api.push(secret);
    }
    // STK-F1-10: telemetry secrets resolve to the docker secrets provisioned on
    // the VPS with these exact names; api and worker use distinct Sentry projects.
    for (const [service, mapping] of Object.entries({
      api: {
        SENTRY_DSN_FILE: 'sentry_dsn_api',
        SENTRY_PUBLIC_DSN_FILE: 'sentry_dsn_web',
        POSTHOG_KEY_FILE: 'posthog_project_api_key',
        BETTER_STACK_SOURCE_TOKEN_FILE: 'betterstack_source_token',
      },
      worker: {
        SENTRY_DSN_FILE: 'sentry_dsn_worker',
        POSTHOG_KEY_FILE: 'posthog_project_api_key',
        BETTER_STACK_SOURCE_TOKEN_FILE: 'betterstack_source_token',
      },
    })) {
      for (const [key, secret] of Object.entries(mapping)) {
        assert.equal(
          services[service].environment[key],
          `/run/secrets/${secret}`,
          `TELEMETRY_SECRET_REQUIRED ${service} ${key}`,
        );
        expectedSecrets[service].push(secret);
      }
    }
    assert.equal(services.api.environment.R2_ACCOUNT_ID, worker.R2_ACCOUNT_ID);
    assert.equal(services.api.environment.R2_ATTACHMENTS_BUCKET, worker.R2_ATTACHMENTS_BUCKET);
    assert.equal(worker.AUTOMATIC_IMPORT_ENABLED, automatic ? 'true' : 'false');
    if (tavily) {
      assert.equal(worker.TAVILY_API_KEY_FILE, '/run/secrets/tavily_api_key');
      expectedSecrets.worker.push('tavily_api_key');
    }
    if (automatic) {
      assert.equal(worker.AUTOMATIC_IMPORT_POLICIES_FILE, '/run/policies/automatic-import.json');
      const mounts = services.worker.volumes ?? [];
      assert.equal(mounts.length, 1);
      assert.equal(mounts[0].type, 'bind');
      assert.equal(mounts[0].target, worker.AUTOMATIC_IMPORT_POLICIES_FILE);
      assert.equal(mounts[0].read_only, true);
      // Compose 2 omits false booleans from its JSON model; true is emitted.
      assert.ok(mounts[0].bind && typeof mounts[0].bind === 'object');
      assert.ok([undefined, false].includes(mounts[0].bind.create_host_path));
    } else assert.equal(services.worker.volumes, undefined);
  } else {
    for (const service of ['api', 'worker'])
      for (const name of [
        'AI_ENABLED',
        'TELEGRAM_ENABLED',
        'R2_ATTACHMENTS_ENABLED',
        'THESPORTSDB_ENABLED',
        'TAVILY_ENABLED',
        'AUTOMATIC_IMPORT_ENABLED',
      ])
        assert.ok([undefined, 'false'].includes(services[service].environment[name]));
  }
  for (const [name, secrets] of Object.entries(expectedSecrets)) {
    const mounted = services[name].secrets ?? [];
    assert.deepEqual(mounted.map((secret) => secret.source).sort(), [...secrets].sort());
    for (const secret of mounted)
      assert.ok([secret.source, `/run/secrets/${secret.source}`].includes(secret.target));
  }
  for (const [name, service] of Object.entries(services)) {
    const mounted = new Set((service.secrets ?? []).map((secret) => secret.source));
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      if (!key.endsWith('_FILE') || typeof value !== 'string') continue;
      // Non-secret file references (e.g. automatic-import policies) are validated separately.
      if (!value.startsWith('/run/secrets/')) continue;
      assert.match(
        value,
        /^\/run\/secrets\/[a-z0-9_]+$/,
        `${name}: ${key} must target /run/secrets`,
      );
      const source = value.replace('/run/secrets/', '');
      assert.ok(
        mounted.has(source),
        `${name}: ${key} points to ${value} but the secret is not mounted by the service`,
      );
      assert.ok(
        config.secrets[source] !== undefined,
        `${name}: ${key} points to ${value} but no top-level source declares it`,
      );
    }
  }
  assert.deepEqual(
    Object.keys(config.secrets).sort(),
    [...new Set(Object.values(expectedSecrets).flat())].sort(),
  );
  const auth = services.api.environment;
  assert.equal(auth.AUTH_ENABLED, 'true');
  assert.equal(auth.BETTER_AUTH_SECRET_FILE, '/run/secrets/auth_secret');
  assert.equal(auth.GOOGLE_CLIENT_SECRET_FILE, '/run/secrets/google_client_secret');
  assert.equal(auth.APP_ORIGIN, `https://${services.web.environment.APP_DOMAIN}`);
  assert.match(auth.APP_ORIGIN, /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);
  assert.ok(!auth.APP_ORIGIN.endsWith('.localhost'));
  assert.equal(
    services.postgres.environment.POSTGRES_PASSWORD_FILE,
    '/run/secrets/postgres_password',
  );
  assert.equal(services.postgres.environment.POSTGRES_PASSWORD, undefined);
  assert.deepEqual(services.migrate.profiles, ['migration']);
  assert.ok(!services.api.depends_on.migrate, 'AUTOMATIC_MIGRATION_REFUSED');
  const ports = services.web.ports;
  assert.equal(ports.length, 2);
  assert.deepEqual(ports.map((port) => port.target).sort(), [8080, 8443]);
  for (const port of ports) {
    if (rehearsal) assert.equal(port.host_ip, '127.0.0.1', 'REHEARSAL_LOOPBACK_REQUIRED');
    else assert.equal(String(port.published), port.target === 8080 ? '80' : '443');
  }
  for (const secret of ['postgres_password', 'db_password', 'auth_secret', 'google_client_secret'])
    assert.equal(typeof config.secrets[secret].file, 'string');
  for (const name of ['database', 'caddy-data', 'caddy-config']) assert.ok(config.volumes[name]);
  assert.ok(
    services.web.volumes.some((volume) => volume.type === 'volume' && volume.target === '/data'),
  );
  return config;
}
