import { describe, expect, it } from 'vitest';
import {
  cpuNotice,
  missingCpuFlags,
  parseCpuFlags,
  parseCpuModel,
} from './cpu';

const OLD = `processor\t: 0
vendor_id\t: AuthenticAMD
model name\t: AMD FX(tm)-8350 Eight-Core Processor
flags\t\t: fpu sse4_2 avx fma bmi1
`;
const NEW = `processor\t: 0
model name\t: Example CPU
flags\t\t: fpu sse4_2 avx avx2 fma bmi2
`;

describe('cpu flags', () => {
  it('reads the flags and the model', () => {
    expect(parseCpuFlags(OLD)?.has('avx')).toBe(true);
    expect(parseCpuFlags(OLD)?.has('avx2')).toBe(false);
    expect(parseCpuModel(OLD)).toBe('AMD FX(tm)-8350 Eight-Core Processor');
    expect(parseCpuFlags('processor : 0\n')).toBeNull();
  });

  it.runIf(process.platform === 'linux')('names a missing AVX2', () => {
    const check = missingCpuFlags(() => OLD);
    expect(check?.missing).toEqual(['avx2']);
    expect(cpuNotice(check)).toContain('AMD FX(tm)-8350');
    expect(cpuNotice(check)).toContain('AVX2');
    expect(cpuNotice(missingCpuFlags(() => NEW))).toBeNull();
  });

  it('says nothing when it cannot tell', () => {
    expect(cpuNotice(null)).toBeNull();
    expect(
      missingCpuFlags(() => {
        throw new Error('no file');
      }),
    ).toBeNull();
  });
});
