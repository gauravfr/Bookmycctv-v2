import type { ConnectionMethod, DeviceBrand, DeviceRegistration, DeviceType } from '@/types/domain';

export interface DeviceRegistrationDraft {
  configurationMode: 'HOST' | 'DIRECT_RTSP';
  authenticationRequired: boolean;
  displayName: string;
  brand: DeviceBrand;
  deviceType: DeviceType;
  connectionMethod: ConnectionMethod;
  hostname: string;
  rtspUrl: string;
  gatewayId: string;
  username: string;
  password: string;
  rtspPort: string;
  httpPort: string;
  onvifPort: string;
}
export type DeviceRegistrationErrors = Partial<Record<keyof DeviceRegistrationDraft, string>>;
const hostnamePattern =
  /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;
const validHost = (value: string) =>
  hostnamePattern.test(value) ||
  (value.split('.').length === 4 &&
    value.split('.').every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255));
const portError = (value: string) =>
  !/^\d+$/.test(value)
    ? 'Enter a whole number.'
    : Number(value) < 1 || Number(value) > 65535
      ? 'Port must be between 1 and 65535.'
      : undefined;

export function validateDeviceRegistration(
  draft: DeviceRegistrationDraft,
): DeviceRegistrationErrors {
  const errors: DeviceRegistrationErrors = {};
  if (draft.displayName.trim().length < 2) errors.displayName = 'Enter at least 2 characters.';
  if (draft.configurationMode === 'HOST' && !draft.username)
    errors.username = 'Device username is required.';
  if (draft.configurationMode === 'HOST' && !draft.password)
    errors.password = 'Device password is required.';
  if (draft.connectionMethod === 'LOCAL_LAN' && draft.configurationMode === 'HOST') {
    if (!draft.hostname.trim()) errors.hostname = 'Hostname or IP address is required.';
    else if (!validHost(draft.hostname.trim()))
      errors.hostname = 'Enter a valid DNS hostname or IPv4 address.';
  }
  if (draft.configurationMode === 'DIRECT_RTSP') {
    const raw = draft.rtspUrl.trim();
    if (/['"]$/.test(raw)) errors.rtspUrl = 'Remove the trailing quotation mark.';
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'rtsp:') errors.rtspUrl = 'The URL must start with rtsp://.';
      if (!parsed.hostname) errors.rtspUrl = 'The RTSP URL must include a hostname or IP address.';
      const embeddedAny = Boolean(parsed.username || parsed.password);
      const embeddedComplete = Boolean(parsed.username && parsed.password);
      const separateAny = Boolean(draft.username || draft.password);
      const separateComplete = Boolean(draft.username && draft.password);
      if (!draft.authenticationRequired && (embeddedAny || separateAny))
        errors.rtspUrl = 'Open RTSP must not include device credentials.';
      else if (embeddedAny && separateAny)
        errors.rtspUrl = 'Use credentials in the URL or the credential fields, not both.';
      else if (draft.authenticationRequired && embeddedAny && !embeddedComplete)
        errors.rtspUrl = 'The embedded RTSP credentials are incomplete.';
      else if (draft.authenticationRequired && !embeddedComplete && !separateComplete)
        errors.username = 'Enter both username and password, or embed both in the RTSP URL.';
    } catch {
      errors.rtspUrl = 'Enter a complete RTSP URL.';
    }
  }
  if (draft.connectionMethod === 'SECURE_GATEWAY' && !draft.gatewayId.trim())
    errors.gatewayId = 'Select or enter an enrolled gateway ID.';
  if (draft.configurationMode === 'HOST') {
    errors.rtspPort = portError(draft.rtspPort);
    errors.httpPort = portError(draft.httpPort);
    errors.onvifPort = portError(draft.onvifPort);
  }
  return Object.fromEntries(
    Object.entries(errors).filter(([, value]) => value),
  ) as DeviceRegistrationErrors;
}

export function buildDeviceRegistrationPayload(draft: DeviceRegistrationDraft): DeviceRegistration {
  return {
    displayName: draft.displayName.trim(),
    brand: draft.brand,
    deviceType: draft.deviceType,
    connectionMethod: draft.connectionMethod,
    configurationMode: draft.configurationMode,
    ...(draft.configurationMode === 'DIRECT_RTSP'
      ? { authenticationRequired: draft.authenticationRequired }
      : {}),
    ...(draft.connectionMethod === 'LOCAL_LAN' && draft.configurationMode === 'HOST'
      ? { hostname: draft.hostname.trim() }
      : {}),
    ...(draft.configurationMode === 'DIRECT_RTSP' ? { rtspUrl: draft.rtspUrl.trim() } : {}),
    ...(draft.connectionMethod === 'SECURE_GATEWAY' ? { gatewayId: draft.gatewayId.trim() } : {}),
    ...(draft.configurationMode === 'HOST' || draft.authenticationRequired
      ? {
          ...(draft.username ? { username: draft.username } : {}),
          ...(draft.password ? { password: draft.password } : {}),
        }
      : {}),
    ...(draft.configurationMode === 'HOST'
      ? {
          rtspPort: Number(draft.rtspPort),
          httpPort: Number(draft.httpPort),
          onvifPort: Number(draft.onvifPort),
        }
      : { rtspPort: 554, httpPort: 80, onvifPort: 80 }),
    streamTransport: 'UDP',
    tlsEnabled: false,
    tlsVerify: true,
  };
}
export const deviceTypeDescriptions: Record<DeviceType, string> = {
  IP_CAMERA: 'A single network camera.',
  DVR: 'A recorder for analogue camera channels.',
  NVR: 'A recorder for IP camera channels.',
  XVR: 'A hybrid recorder supporting multiple camera technologies.',
};
export const unavailableConnectionReason: Partial<Record<ConnectionMethod, string>> = {
  SECURE_GATEWAY:
    'Enrollment exists, but device command and media relay transport are not implemented.',
  VENDOR_CLOUD: 'No authorized vendor-cloud integration is configured.',
};
