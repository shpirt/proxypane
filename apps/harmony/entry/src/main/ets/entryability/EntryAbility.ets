/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { AbilityConstant, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { parseSessionPreferences, ThemeMode } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../control/HarmonyPreferencesStorage';
import { appendLifecycleLog } from '../control/LifecycleLog';

const DOMAIN = 0x0000;

function toColorMode(themeMode: ThemeMode): ConfigurationConstant.ColorMode {
  if (themeMode === 'dark') {
    return ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }
  if (themeMode === 'light') {
    return ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  }
  return ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
}

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    try {
      let mode = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
      try {
        const raw = new HarmonyPreferencesStorage(this.context).readSync();
        if (raw !== undefined) {
          mode = toColorMode(parseSessionPreferences(raw).themeMode);
        }
      } catch (_prefErr) {
        mode = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
      }
      this.context.getApplicationContext().setColorMode(mode);
    } catch (err) {
      hilog.error(DOMAIN, 'testTag', 'Failed to set colorMode. Cause: %{public}s', JSON.stringify(err));
    }
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onCreate');
    appendLifecycleLog(this.context.filesDir, 'ui', 'EntryAbility.onCreate');
  }

  onDestroy(): void {
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onDestroy');
    appendLifecycleLog(this.context.filesDir, 'ui', 'EntryAbility.onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // Main window is created, set main page for this ability
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onWindowStageCreate');

    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, 'testTag', 'Failed to load the content. Cause: %{public}s', JSON.stringify(err));
        return;
      }
      hilog.info(DOMAIN, 'testTag', 'Succeeded in loading the content.');
    });
  }

  onWindowStageDestroy(): void {
    // Main window is destroyed, release UI related resources
    hilog.info(DOMAIN, 'testTag', '%{public}s', 'Ability onWindowStageDestroy');
  }

  onForeground(): void {
    // Ability has brought to foreground
    hilog.info(DOMAIN, 'ProxyPaneUI', '%{public}s', 'Ability onForeground');
    appendLifecycleLog(this.context.filesDir, 'ui', 'EntryAbility.onForeground');
    this.context.eventHub.emit('pp:foreground');
  }

  onBackground(): void {
    // Ability has back to background
    hilog.info(DOMAIN, 'ProxyPaneUI', '%{public}s', 'Ability onBackground');
    appendLifecycleLog(this.context.filesDir, 'ui', 'EntryAbility.onBackground');
    this.context.eventHub.emit('pp:background');
  }
}