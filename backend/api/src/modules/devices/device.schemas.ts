import { z } from 'zod';
import { connectionMethods, deviceBrands, deviceTypes } from './device.model.js';
const port = z.number().int().min(1).max(65535);
const deviceRegistrationBase = z
  .object({
    displayName: z.string().trim().min(2).max(120),
    brand: z.enum(deviceBrands),
    deviceType: z.enum(deviceTypes),
    connectionMethod: z.enum(connectionMethods),
    configurationMode: z.enum(['HOST', 'DIRECT_RTSP']).default('HOST'),
    authenticationRequired: z.boolean().optional(),
    hostname: z.string().trim().min(1).max(253).optional(),
    rtspUrl: z.string().trim().max(2048).optional(),
    publicEndpoint: z.string().trim().max(253).optional(),
    gatewayId: z.string().optional(),
    username: z.string().max(128).optional(),
    password: z.string().max(256).optional(),
    rtspPort: port.default(554),
    httpPort: port.default(80),
    onvifPort: port.default(80),
    vendorPort: port.optional(),
    model: z.string().trim().max(120).optional(),
    serialNumber: z.string().trim().max(120).optional(),
    firmwareVersion: z.string().trim().max(120).optional(),
    customRtspPath: z
      .string()
      .trim()
      .max(500)
      .refine(
        (value) => !value.includes('@') && !value.includes('://'),
        'must be a path without credentials',
      )
      .optional(),
    streamTransport: z.literal('UDP').default('UDP'),
    tlsEnabled: z.boolean().default(false),
    tlsVerify: z.boolean().default(true),
  })
  .strict();
export const deviceRegistrationSchema = deviceRegistrationBase.superRefine((value, context) => {
  if (
    value.configurationMode === 'HOST' &&
    value.connectionMethod === 'LOCAL_LAN' &&
    !value.hostname
  )
    context.addIssue({
      code: 'custom',
      path: ['hostname'],
      message: 'hostname is required for LOCAL_LAN',
    });
  if (value.connectionMethod === 'SECURE_GATEWAY' && !value.gatewayId)
    context.addIssue({
      code: 'custom',
      path: ['gatewayId'],
      message: 'gatewayId is required for SECURE_GATEWAY',
    });
  if (value.configurationMode === 'HOST' && (!value.username || !value.password))
    context.addIssue({
      code: 'custom',
      path: ['username'],
      message: 'device credentials are required',
    });
  if (value.configurationMode === 'DIRECT_RTSP') {
    if (!value.rtspUrl) {
      context.addIssue({
        code: 'custom',
        path: ['rtspUrl'],
        message: 'complete RTSP URL is required',
      });
      return;
    }
    try {
      const parsed = new URL(value.rtspUrl);
      decodeURIComponent(parsed.username);
      decodeURIComponent(parsed.password);
      if (parsed.protocol !== 'rtsp:' || !parsed.hostname)
        context.addIssue({
          code: 'custom',
          path: ['rtspUrl'],
          message: 'must be a complete rtsp:// URL',
        });
      if (/['"]$/.test(value.rtspUrl))
        context.addIssue({
          code: 'custom',
          path: ['rtspUrl'],
          message: 'remove the trailing quotation mark',
        });
      const embeddedAny = Boolean(parsed.username || parsed.password);
      const embeddedComplete = Boolean(parsed.username && parsed.password);
      const separateAny = Boolean(value.username || value.password);
      const separateComplete = Boolean(value.username && value.password);
      if (value.authenticationRequired === false && (embeddedAny || separateAny))
        context.addIssue({
          code: 'custom',
          path: ['rtspUrl'],
          message: 'open RTSP must not include credentials',
        });
      else if (embeddedAny && separateAny)
        context.addIssue({
          code: 'custom',
          path: ['rtspUrl'],
          message: 'credentials must not be supplied twice',
        });
      else if (value.authenticationRequired !== false && !embeddedComplete && !separateComplete)
        context.addIssue({
          code: 'custom',
          path: ['username'],
          message: 'RTSP credentials are required',
        });
      if (embeddedAny && !embeddedComplete)
        context.addIssue({
          code: 'custom',
          path: ['rtspUrl'],
          message: 'embedded credentials are incomplete',
        });
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['rtspUrl'],
        message: 'must be a valid complete RTSP URL',
      });
    }
  }
  if (value.brand === 'GENERIC_RTSP' && value.configurationMode !== 'DIRECT_RTSP')
    context.addIssue({
      code: 'custom',
      path: ['brand'],
      message: 'Generic RTSP is available only in Direct RTSP mode',
    });
});
export const deviceUpdateSchema = deviceRegistrationBase
  .omit({ brand: true, deviceType: true, connectionMethod: true })
  .partial()
  .strict();
export const fieldDefinitionQuery = z.object({
  brand: z.enum(deviceBrands),
  type: z.enum(deviceTypes),
  method: z.enum(connectionMethods),
});
export const fieldDefinitions = (brand: string, type: string, method: string) => ({
  brand,
  type,
  method,
  fields: [
    {
      name: 'displayName',
      required: true,
      type: 'string',
      constraints: { minLength: 2, maxLength: 120 },
    },
    {
      name: 'hostname',
      required: method === 'LOCAL_LAN',
      type: 'hostname',
      description: 'Approved device hostname or IPv4 address',
    },
    { name: 'gatewayId', required: method === 'SECURE_GATEWAY', type: 'objectId' },
    { name: 'username', required: true, type: 'string', secret: true },
    { name: 'password', required: true, type: 'password', secret: true },
    { name: 'rtspPort', required: true, type: 'port', default: 554 },
    { name: 'onvifPort', required: true, type: 'port', default: 80 },
    { name: 'httpPort', required: true, type: 'port', default: 80 },
    {
      name: 'customRtspPath',
      required: brand === 'CP_PLUS',
      type: 'path',
      description:
        'Optional for ONVIF-discovered streams; recommended for model-specific CP Plus RTSP',
    },
  ],
});
