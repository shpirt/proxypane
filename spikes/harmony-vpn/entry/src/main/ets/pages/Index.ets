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

import nativeProbe from 'libnativeprobe.so';
import { GoLifecyclePanel } from '../components/GoLifecyclePanel';
import { VpnProbePanel } from '../components/VpnProbePanel';

@Entry
@Component
struct Index {
  @State result: string = '尚未调用 Native';
  @State attempts: number = 0;
  @State probeMode: string = 'NOT RUN';
  @State goResult: string = 'NOT RUN：尚未调用 Go';
  @State goRuns: number = 0;
  @State section: string = 'scalar';

  aboutToAppear(): void {
    try {
      this.probeMode = nativeProbe.getProbeMode();
    } catch (error) {
      this.probeMode = `FAIL：${(error as Error).message}`;
    }
  }

  private observeAdd(left: number, right: number, expectRejection: boolean): void {
    this.attempts += 1;
    try {
      const actual = nativeProbe.add(left, right);
      if (expectRejection) {
        this.result = `检查失败：非法输入返回了 ${actual}`;
      } else if (actual === 42) {
        this.result = `Native 返回：20 + 22 = ${actual}`;
      } else {
        this.result = `检查失败：期望 42，实际返回 ${actual}`;
      }
    } catch (error) {
      const nativeError = error as Error;
      this.result = `Native 异常：${nativeError.message}`;
    }
  }

  private checkGoValue(label: string, left: number, right: number, expected: number): string {
    try {
      const actual = nativeProbe.goAdd(left, right);
      return actual === expected ? `PASS ${label}：${actual}` :
        `FAIL ${label}：期望 ${expected}，实际 ${actual}`;
    } catch (error) {
      return `FAIL ${label}：${(error as Error).message}`;
    }
  }

  private checkGoRejection(label: string, left: number, right: number): string {
    try {
      const actual = nativeProbe.goAdd(left, right);
      return `FAIL ${label}：非法输入返回 ${actual}`;
    } catch (error) {
      const message = (error as Error).message;
      return message === 'goAdd requires finite int32 integers' ?
        `PASS ${label}：${message}` : `FAIL ${label}：意外异常 ${message}`;
    }
  }

  private runGoChecks(): void {
    if (this.probeMode !== 'go') {
      this.goResult = 'NOT RUN：此构建未启用 Go';
      return;
    }
    this.goRuns += 1;
    const lines: string[] = [
      this.checkGoValue('20 + 22', 20, 22, 42),
      this.checkGoValue('MAX + MAX', 2147483647, 2147483647, 4294967294),
      this.checkGoValue('MIN + MIN', -2147483648, -2147483648, -4294967296),
      this.checkGoValue('0 + 0', 0, 0, 0),
      this.checkGoValue('MAX + MIN', 2147483647, -2147483648, -1),
      this.checkGoRejection('小数', 0.5, 1),
      this.checkGoRejection('高于 int32 上界', 2147483648, 0),
      this.checkGoRejection('低于 int32 下界', -2147483649, 0),
      this.checkGoRejection('NaN', Number.NaN, 0),
      this.checkGoRejection('Infinity', Number.POSITIVE_INFINITY, 0)
    ];
    this.goResult = lines.join('\n');
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Text('M1 会话探针')
          .fontSize(26)
          .fontWeight(FontWeight.Bold)
        Text('API26 / arm64-v8a')
          .fontSize(16)
        Text(`实际模块模式：${this.probeMode}`)
          .id('probe-mode')
        Row({ space: 8 }) {
          Button('标量').id('tab-scalar').onClick(() => { this.section = 'scalar'; })
          Button('Go 会话').id('tab-go-session').onClick(() => { this.section = 'go'; })
          Button('VPN 会话').id('tab-vpn-session').onClick(() => { this.section = 'vpn'; })
        }
        if (this.section === 'go') {
          GoLifecyclePanel()
        } else if (this.section === 'vpn') {
          VpnProbePanel()
        } else {
          Button('调用 C++：20 + 22')
            .id('native-add')
            .onClick(() => this.observeAdd(20, 22, false))
          Button('观察 NaN 拒绝')
            .id('native-reject-nan')
            .onClick(() => this.observeAdd(Number.NaN, 1, true))
          Button('观察结果溢出拒绝')
            .id('native-reject-overflow')
            .onClick(() => this.observeAdd(Number.MAX_VALUE, Number.MAX_VALUE, true))
          Text(`调用次数：${this.attempts}`)
            .id('native-attempts')
          Text(this.result)
            .id('native-result')
            .fontSize(18)
          if (this.probeMode === 'go') {
            Button('运行 Go 标量检查（10 项）')
              .id('go-run-checks')
              .onClick(() => this.runGoChecks())
          } else {
            Text('Go 检查 NOT RUN：模块未报告启用 Go')
              .id('go-unavailable')
          }
          Text(`Go 检查轮数：${this.goRuns}`)
            .id('go-runs')
          Text(this.goResult)
            .id('go-results')
            .fontSize(16)
          Text('标量页仅验证本地调用；会话实验分别在 Go 与 VPN 页执行。尚未接入 sing-box。')
            .fontSize(14)
        }
      }
      .padding(24)
      .width('100%')
    }
    .height('100%')
    .width('100%')
  }
}
