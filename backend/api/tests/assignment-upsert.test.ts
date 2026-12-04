
import { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraAssignmentModel } from '../src/modules/assignments/camera-assignment.model.js';
import { upsertCameraAssignment } from '../src/modules/users/admin.routes.js';

describe('camera assignment mutation', () => {
  afterEach(() => vi.restoreAllMocks());

  const createInput = () => ({
    organizationId: new Types.ObjectId(),
    clientId: new Types.ObjectId(),
    cameraId: new Types.ObjectId(),
    assignedBy: new Types.ObjectId(),
    permissions: ['camera:view'] as ('camera:view')[],
  });

  it('upserts the organization-scoped client-camera pair', async () => {
    const input = createInput();

    const assignment = {
      organizationId: input.organizationId,
      clientId: input.clientId,
      cameraId: input.cameraId,
    };

    const exists = vi
      .spyOn(CameraAssignmentModel, 'exists')
      .mockResolvedValue(null);

    const update = vi
      .spyOn(CameraAssignmentModel, 'findOneAndUpdate')
      .mockResolvedValue(assignment as never);

    await expect(
      upsertCameraAssignment(input),
    ).resolves.toBe(assignment);

    expect(exists).toHaveBeenCalledWith({
      organizationId: input.organizationId,
      cameraId: input.cameraId,
      clientId: { $ne: input.clientId },
    });

    expect(update).toHaveBeenCalledWith(
      {
        organizationId: input.organizationId,
        clientId: input.clientId,
        cameraId: input.cameraId,
      },
      expect.objectContaining({
        $set: {
          permissions: input.permissions,
          assignedBy: input.assignedBy,
        },
        $setOnInsert: {
          assignedAt: expect.any(Date),
        },
      }),
      {
        new: true,
        upsert: true,
        runValidators: true,
      },
    );
  });

  it('rejects a camera already assigned to another client', async () => {
    const input = createInput();

    vi.spyOn(CameraAssignmentModel, 'exists')
      .mockResolvedValue({
        _id: new Types.ObjectId(),
      } as never);

    const update = vi
      .spyOn(CameraAssignmentModel, 'findOneAndUpdate')
      .mockResolvedValue(null);

    await expect(
      upsertCameraAssignment(input),
    ).rejects.toMatchObject({
      code: 'CAMERA_ALREADY_ASSIGNED',
    });

    expect(update).not.toHaveBeenCalled();
  });

  it('handles a database duplicate-key assignment conflict', async () => {
    const input = createInput();

    vi.spyOn(CameraAssignmentModel, 'exists')
      .mockResolvedValue(null);

    vi.spyOn(CameraAssignmentModel, 'findOneAndUpdate')
      .mockRejectedValue(
        Object.assign(new Error('Duplicate key'), {
          code: 11000,
        }),
      );

    await expect(
      upsertCameraAssignment(input),
    ).rejects.toMatchObject({
      code: 'CAMERA_ALREADY_ASSIGNED',
    });
  });

  it('allows repeated assignment to the same client', async () => {
    const input = createInput();

    const assignment = {
      _id: new Types.ObjectId(),
      organizationId: input.organizationId,
      clientId: input.clientId,
      cameraId: input.cameraId,
    };

    vi.spyOn(CameraAssignmentModel, 'exists')
      .mockResolvedValue(null);

    vi.spyOn(CameraAssignmentModel, 'findOneAndUpdate')
      .mockResolvedValue(assignment as never);

    const first = await upsertCameraAssignment(input);
    const second = await upsertCameraAssignment(input);

    expect(first).toBe(assignment);
    expect(second).toBe(assignment);
  });

  it('preserves unexpected database errors', async () => {
    const input = createInput();
    const error = new Error('Database unavailable');

    vi.spyOn(CameraAssignmentModel, 'exists')
      .mockResolvedValue(null);

    vi.spyOn(CameraAssignmentModel, 'findOneAndUpdate')
      .mockRejectedValue(error);

    await expect(
      upsertCameraAssignment(input),
    ).rejects.toBe(error);
  });
});
