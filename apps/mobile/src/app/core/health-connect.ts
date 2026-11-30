import { InjectionToken, inject } from '@angular/core';
import { OS } from '@ng-native/device';

/** A Health Connect permission, as `react-native-health-connect` spells it. */
export interface HealthPermission {
  accessType: 'read' | 'write';
  recordType: string;
}

/** The part of an exercise session the sync reads. */
export interface HealthExerciseSession {
  startTime: string;
  endTime: string;
  exerciseType: number;
  title?: string;
  metadata?: { id?: string; dataOrigin?: string; recordingMethod?: number };
}

/**
 * The part of `react-native-health-connect` the app uses. An interface rather than the module, so
 * tests in Node, which cannot load React Native, provide a fake.
 */
export interface HealthConnectModule {
  getSdkStatus(): Promise<number>;
  initialize(): Promise<boolean>;
  requestPermission(permissions: HealthPermission[]): Promise<HealthPermission[]>;
  getGrantedPermissions(): Promise<HealthPermission[]>;
  openHealthConnectSettings(): void;
  readRecords(
    recordType: 'ExerciseSession',
    options: {
      timeRangeFilter: { operator: 'between'; startTime: string; endTime: string };
      pageSize?: number;
      pageToken?: string;
    },
  ): Promise<{ records: HealthExerciseSession[]; pageToken?: string }>;
  aggregateRecord(request: {
    recordType: 'Distance';
    timeRangeFilter: { operator: 'between'; startTime: string; endTime: string };
    dataOriginFilter?: string[];
  }): Promise<{ DISTANCE: { inKilometers: number } }>;
}

/** `getSdkStatus` answers. */
export const SDK_STATUS = { unavailable: 1, updateRequired: 2, available: 3 } as const;

/**
 * Health Connect, Android's on-device store that Samsung Health, Garmin Connect, Fitbit and most
 * fitness band apps write workouts to. Null on iOS, and wherever the native module is missing.
 */
export const HEALTH_CONNECT = new InjectionToken<HealthConnectModule | null>('HEALTH_CONNECT', {
  providedIn: 'root',
  factory: () => {
    if (inject(OS) !== 'android') return null;
    try {
      return require('react-native-health-connect') as HealthConnectModule;
    } catch {
      return null;
    }
  },
});
