import { Alert } from 'react-native';
import { meterJumpWarningMessage } from './bulkMeter';

/** Resolves true when the reading is plausible or the operator confirms it. */
export function confirmMeterJump(
  params: Parameters<typeof meterJumpWarningMessage>[0],
): Promise<boolean> {
  const message = meterJumpWarningMessage(params);
  if (!message) return Promise.resolve(true);
  return new Promise(resolve => {
    Alert.alert(
      'Unusually high reading',
      message,
      [
        { text: 'Check again', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Reading is correct', onPress: () => resolve(true) },
      ],
      { cancelable: false },
    );
  });
}
