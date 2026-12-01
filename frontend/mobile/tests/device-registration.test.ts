import { describe, expect, it } from 'vitest';
import {
  buildDeviceRegistrationPayload,
  validateDeviceRegistration,
  type DeviceRegistrationDraft,
} from '../src/features/device-registration';

const valid = (): DeviceRegistrationDraft => ({
  configurationMode: 'HOST',
  authenticationRequired: true,
  displayName: 'Front gate NVR',
  brand: 'HIKVISION',
  deviceType: 'NVR',
  connectionMethod: 'LOCAL_LAN',
  hostname: 'camera.example.test',
  rtspUrl: '',
  gatewayId: '',
  username: 'installer',
  password: 'secret',
  rtspPort: '8554',
  httpPort: '8080',
  onvifPort: '8000',
});

describe('device registration', () => {
  it('accepts backend-compatible DNS hosts and nonstandard ports', () =>
    expect(validateDeviceRegistration(valid())).toEqual({}));
  it('rejects invalid ports and hosts in hostname mode', () => {
    const errors = validateDeviceRegistration({
      ...valid(),
      hostname: 'bad host',
      rtspPort: '70000',
    });
    expect(errors.hostname).toBeTruthy();
    expect(errors.rtspPort).toBeTruthy();
  });
  it('validates a complete direct URL and rejects conflicting credentials', () => {
    const errors = validateDeviceRegistration({
      ...valid(),
      configurationMode: 'DIRECT_RTSP',
      authenticationRequired: true,
      rtspUrl: 'rtsp://embedded:secret@camera.example.test/live',
    });
    expect(errors.rtspUrl).toContain('not both');
    const accepted = validateDeviceRegistration({
      ...valid(),
      configurationMode: 'DIRECT_RTSP',
      authenticationRequired: true,
      rtspUrl: 'rtsp://camera.example.test/live',
    });
    expect(accepted).toEqual({});
  });
  it('requires the conditional gateway identifier without clearing other values', () => {
    const draft = { ...valid(), connectionMethod: 'SECURE_GATEWAY' as const, gatewayId: '' };
    expect(validateDeviceRegistration(draft).gatewayId).toBeTruthy();
    expect(draft.password).toBe('secret');
  });
  it('maps only the exact backend payload and trims non-secret fields', () => {
    const payload = buildDeviceRegistrationPayload({
      ...valid(),
      displayName: '  Gate  ',
      hostname: ' cam.local ',
    });
    expect(payload).toMatchObject({
      displayName: 'Gate',
      hostname: 'cam.local',
      rtspPort: 8554,
      tlsVerify: true,
    });
    expect(payload).not.toHaveProperty('gatewayId');
    expect(payload.streamTransport).toBe('UDP');
  });
  it('omits host fields from direct RTSP payloads', () => {
    const payload = buildDeviceRegistrationPayload({
      ...valid(),
      configurationMode: 'DIRECT_RTSP',
      authenticationRequired: false,
      rtspUrl: 'rtsp://camera.example.test/live',
      username: '',
      password: '',
    });
    expect(payload.rtspUrl).toBe('rtsp://camera.example.test/live');
    expect(payload).not.toHaveProperty('hostname');
    expect(payload).not.toHaveProperty('username');
    expect(payload).not.toHaveProperty('password');
  });
  it('rejects credentials in open mode and incomplete protected credentials', () => {
    expect(
      validateDeviceRegistration({
        ...valid(),
        configurationMode: 'DIRECT_RTSP',
        authenticationRequired: false,
        rtspUrl: 'rtsp://user:secret@camera.example.test/live',
        username: '',
        password: '',
      }).rtspUrl,
    ).toContain('must not include');
    expect(
      validateDeviceRegistration({
        ...valid(),
        configurationMode: 'DIRECT_RTSP',
        authenticationRequired: true,
        rtspUrl: 'rtsp://camera.example.test/live',
        password: '',
      }).username,
    ).toBeTruthy();
  });
  it('rejects accidental trailing quotes', () => {
    const errors = validateDeviceRegistration({
      ...valid(),
      configurationMode: 'DIRECT_RTSP',
      authenticationRequired: false,
      username: '',
      password: '',
      rtspUrl: 'rtsp://camera.example.test/live"',
    });
    expect(errors.rtspUrl).toContain('quotation');
  });
});
