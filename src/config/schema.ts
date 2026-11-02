import { posix, win32 } from 'node:path';
import { z } from 'zod';
import { validateHost, normalizeRoute } from '../utils/url.js';

export const hostSchema = z
  .string()
  .trim()
  .min(1, 'Host IP or domain is required.')
  .refine(
    (val) => validateHost(val),
    {
      message: 'Must be a valid IPv4 address, IPv6 address, or domain name (e.g. 123.45.67.89 or example.com).',
    }
  );

export const routeSchema = z
  .string()
  .trim()
  .min(1, 'Route cannot be empty.')
  .transform((val) => normalizeRoute(val));

export const portSchema = z
  .number()
  .int()
  .min(1, 'Port must be between 1 and 65535.')
  .max(65535, 'Port must be between 1 and 65535.')
  .nullable()
  .optional();

export const protocolSchema = z.enum(['http', 'https']);

export const serverConfigSchema = z.object({
  protocol: protocolSchema,
  host: hostSchema,
  port: portSchema,
  route: routeSchema,
});

export const branchSchema = z.string().trim().min(1, 'Branch name cannot be empty.');

export const repositoryConfigSchema = z.object({
  owner: z.string().trim().min(1, 'Repository owner is required.'),
  name: z.string().trim().min(1, 'Repository name is required.'),
  branch: branchSchema.optional(),
});

export const DEFAULT_DEPLOY_TIMEOUT_SECONDS = 600;

export const deployCommandSchema = z
  .string()
  .trim()
  .min(1, 'Deploy command cannot be empty.')
  .refine((val) => !/[\r\n]/.test(val), { message: 'Deploy command must not contain newline characters.' })
  .refine((val) => !val.includes('\0'), { message: 'Deploy command must not contain null bytes.' });

export const deployArgsSchema = z
  .array(
    z.string().refine((val) => !val.includes('\0'), { message: 'Deploy arguments must not contain null bytes.' })
  )
  .default([]);

/** Absolute by POSIX or Windows rules, so a Linux VPS path can be set from a Windows machine and vice versa. */
export const deployCwdSchema = z
  .string()
  .trim()
  .min(1, 'Deploy working directory cannot be empty.')
  .refine((val) => posix.isAbsolute(val) || win32.isAbsolute(val), {
    message: 'Deploy working directory must be an absolute path (e.g. /srv/app).',
  });

export const deployTimeoutSchema = z
  .number({ invalid_type_error: 'Deploy timeout must be a number of seconds.' })
  .int('Deploy timeout must be a whole number of seconds.')
  .min(10, 'Deploy timeout must be between 10 and 3600 seconds.')
  .max(3600, 'Deploy timeout must be between 10 and 3600 seconds.')
  .default(DEFAULT_DEPLOY_TIMEOUT_SECONDS);

export const deployConfigSchema = z.object({
  command: deployCommandSchema,
  args: deployArgsSchema,
  cwd: deployCwdSchema.optional(),
  timeoutSeconds: deployTimeoutSchema,
});

/** Deploy config as accepted from the user, before defaults (`args`, `timeoutSeconds`) are applied. */
export type DeployConfigInput = z.input<typeof deployConfigSchema>;

export const cliConfigSchema = z.object({
  github: z
    .object({
      username: z.string().trim().min(1),
    })
    .optional(),
  repository: repositoryConfigSchema.optional(),
  server: serverConfigSchema.optional(),
  deploy: deployConfigSchema.optional(),
});

export const webhookUrlSchema = z
  .string()
  .url('Must be a valid Webhook URL (e.g. http://123.45.67.89/github-webhook).');
