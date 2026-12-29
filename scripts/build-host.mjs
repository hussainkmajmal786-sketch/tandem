// Compiles the Windows helper. On Windows it uses the compiler built into the system.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

mkdirSync('native/bin', { recursive: true });
const out = join('native', 'bin', 'TandemHost.exe');
const src = join('native', 'TandemHost.cs');
const libs = ['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll'];

if (process.platform === 'win32') {
  const base = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  execFileSync(join(base, 'csc.exe'), ['/nologo', '/optimize', '/target:exe', `/lib:${join(base, 'WPF')}`, `/out:${out}`, ...libs.map((l) => `/r:${l}`), src], { stdio: 'inherit' });
} else {
  // Elsewhere this needs mono's mcs and the .NET Framework 4.8 reference assemblies.
  const ref = process.env.NETFX_REF ?? 'native/ref';
  if (!existsSync(join(ref, 'mscorlib.dll'))) { console.error('Set NETFX_REF to the .NET Framework 4.8 reference assemblies, or build on Windows.'); process.exit(1); }
  execFileSync('mcs', ['-langversion:5', '-optimize', '-nostdlib', '-target:exe', `-out:${out}`, `-r:${join(ref, 'mscorlib.dll')}`, ...libs.map((l) => `-r:${join(ref, l)}`), src], { stdio: 'inherit' });
}
console.log(`Built ${out}`);
