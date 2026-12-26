using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class WiredPortalLauncher
{
    const uint StartUseStdHandles = 0x100;
    const uint CreateSuspended = 0x4;
    const uint CreateNoWindow = 0x08000000;
    const uint DuplicateSameAccess = 2;
    const uint KillOnJobClose = 0x2000;
    static readonly IntPtr InvalidHandle = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public uint cb;
        public IntPtr reserved, desktop, title;
        public uint x, y, xSize, ySize, xCount, yCount, fill, flags;
        public ushort showWindow, reservedSize;
        public IntPtr reservedBuffer, input, output, error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation
    {
        public IntPtr process, thread;
        public uint processId, threadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobBasicLimits
    {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minWorkingSet, maxWorkingSet;
        public uint activeProcessLimit;
        public UIntPtr affinity;
        public uint priorityClass, schedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobIo
    {
        public ulong readOp, writeOp, otherOp, readBytes, writeBytes, otherBytes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public JobBasicLimits basic;
        public JobIo io;
        public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess,
        out IntPtr target, uint desiredAccess, bool inheritable, uint options);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern IntPtr CreateFileW(string path, uint access, uint sharing, IntPtr security,
        uint creationDisposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    static extern bool CreateProcessW(string image, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string directory,
        ref StartupInfo startup, out ProcessInformation process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    static bool Valid(IntPtr handle) { return handle != IntPtr.Zero && handle != InvalidHandle; }

    static IntPtr Duplicate(IntPtr original)
    {
        IntPtr process = GetCurrentProcess(), copy;
        if (!Valid(original) || !DuplicateHandle(process, original, process, out copy, 0, true, DuplicateSameAccess))
            throw new IOException("Could not inherit browser pipes.");
        return copy;
    }

    static void Close(IntPtr handle) { if (Valid(handle)) CloseHandle(handle); }

    static string QuoteFile(string path)
    {
        if (!Path.IsPathRooted(path) || path.EndsWith("\\", StringComparison.Ordinal) || path.Contains("\""))
            throw new IOException("Path is not absolute.");
        return "\"" + path + "\"";
    }

    // Browser-owned stdin/stdout stay byte streams. Credentials never enter the
    // command line, an environment variable, a text transcoder, or a wrapper log.
    internal static int Main(string[] ignored)
    {
        IntPtr job = IntPtr.Zero, nul = IntPtr.Zero;
        StartupInfo startup = new StartupInfo();
        ProcessInformation child = new ProcessInformation();
        bool started = false;
        try
        {
            string home = AppDomain.CurrentDomain.BaseDirectory;
            string python = File.ReadAllText(Path.Combine(home, "python-path.txt"), Encoding.UTF8).Trim();
            string script = Path.Combine(home, "lan_host.py");
            if (!File.Exists(python) || !File.Exists(script) ||
                !String.Equals(Path.GetFileName(python), "python.exe", StringComparison.OrdinalIgnoreCase))
                return 2;
            StringBuilder command = new StringBuilder(QuoteFile(python) + " -I " + QuoteFile(script));

            startup.cb = (uint)Marshal.SizeOf(typeof(StartupInfo));
            startup.flags = StartUseStdHandles;
            startup.input = Duplicate(GetStdHandle(-10));
            startup.output = Duplicate(GetStdHandle(-11));
            nul = CreateFileW("NUL", 0x40000000, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
            startup.error = Duplicate(nul);
            Close(nul); nul = IntPtr.Zero;

            job = CreateJobObjectW(IntPtr.Zero, null);
            JobLimits limits = new JobLimits();
            limits.basic.flags = KillOnJobClose;
            if (!Valid(job) || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))))
                return 3;
            if (!CreateProcessW(python, command, IntPtr.Zero, IntPtr.Zero, true, CreateNoWindow | CreateSuspended,
                    IntPtr.Zero, home, ref startup, out child))
                return 4;
            started = true;
            Close(startup.input); startup.input = IntPtr.Zero;
            Close(startup.output); startup.output = IntPtr.Zero;
            Close(startup.error); startup.error = IntPtr.Zero;
            if (!AssignProcessToJobObject(job, child.process) || ResumeThread(child.thread) == uint.MaxValue)
                return 5;
            if (WaitForSingleObject(child.process, 40000U) != 0U)
                return 6;
            uint exit;
            return GetExitCodeProcess(child.process, out exit) ? unchecked((int)exit) : 7;
        }
        catch (Exception)
        {
            // stdout is reserved for native messaging, and no details need logging.
            return 8;
        }
        finally
        {
            if (started)
            {
                uint exitCode;
                if (GetExitCodeProcess(child.process, out exitCode) && exitCode == 259)
                    TerminateProcess(child.process, 6);
            }
            Close(child.thread); Close(child.process); Close(job);
            Close(startup.input); Close(startup.output); Close(startup.error); Close(nul);
        }
    }
}
