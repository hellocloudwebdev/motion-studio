export {
  LOTTIE_ADAPTER_MANIFEST,
  createLottieAdapter,
  mapLottieFrameToProjectFrame,
  validateLottieDocument
} from './lottie.mjs';
export {
  PIXIJS_ADAPTER_MANIFEST,
  createPixiJsAdapter,
  validatePixiLayer
} from './pixijs.mjs';
export {
  RIVE_ADAPTER_MANIFEST,
  createRiveAdapter,
  validateRiveBuffer,
  validateRiveStateMachineSpec
} from './rive.mjs';
export {
  REMOTION_ADAPTER_MANIFEST,
  REMOTION_LICENSE_NOTICE,
  buildRemotionReelScaffold,
  createRemotionAdapter
} from './remotion.mjs';

import { createLottieAdapter } from './lottie.mjs';
import { createPixiJsAdapter } from './pixijs.mjs';
import { createRemotionAdapter } from './remotion.mjs';
import { createRiveAdapter } from './rive.mjs';

export function getCreativeAdapters(options = {}) {
  return [
    createLottieAdapter(),
    createPixiJsAdapter(options.pixijs),
    createRiveAdapter(options.rive),
    createRemotionAdapter(options.remotion)
  ];
}
