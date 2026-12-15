// x64 Windows review-only launcher. No path, setting, secret or spreadsheet data on argv.
// cl /std:c++17 /O2 /W4 /EHsc /MT /guard:cf review-job.cpp /link /DYNAMICBASE /NXCOMPAT
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <vector>
#include <cstdint>

namespace {
void require(bool ok) {
    if (!ok) throw std::runtime_error("review unavailable");
}
struct Handle {
    HANDLE h = nullptr;
    explicit Handle(HANDLE value = nullptr) : h(value) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); }
};
struct Attributes {
    std::vector<unsigned char> memory;
    LPPROC_THREAD_ATTRIBUTE_LIST list = nullptr;
    explicit Attributes(DWORD count) {
        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, count, 0, &bytes);
        require(bytes > 0);
        memory.resize(bytes);
        list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory.data());
        require(InitializeProcThreadAttributeList(list, count, 0, &bytes) != FALSE);
    }
    ~Attributes() { DeleteProcThreadAttributeList(list); }
};
unsigned long long positive(const std::wstring& digits, unsigned long long maximum) {
    require(!digits.empty() && digits.size() <= 16 && digits.front() != L'0' &&
            digits.find_first_not_of(L"0123456789") == std::wstring::npos);
    const auto value = std::stoull(digits, nullptr, 10);
    require(value <= maximum);
    return value;
}
void duplicatePipe(DWORD id, Handle& target) {
    HANDLE src = GetStdHandle(id);
    require(src && src != INVALID_HANDLE_VALUE && GetFileType(src) == FILE_TYPE_PIPE);
    require(DuplicateHandle(GetCurrentProcess(), src, GetCurrentProcess(), &target.h,
                            0, TRUE, DUPLICATE_SAME_ACCESS) != FALSE);
}
void send(const std::string& line) {
    DWORD sent = 0;
    require(WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line.data(), static_cast<DWORD>(line.size()),
                      &sent, nullptr) && sent == line.size());
}
DWORD active(HANDLE job) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION stats{};
    require(QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &stats, sizeof(stats), nullptr) != FALSE);
    return stats.ActiveProcesses;
}
constexpr DWORD requiredFlags = JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
                                JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
void checkLimits(HANDLE job, SIZE_T approved) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    require(QueryInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits), nullptr) != FALSE);
    require(limits.BasicLimitInformation.LimitFlags == requiredFlags &&
            limits.BasicLimitInformation.ActiveProcessLimit == 1 &&
            limits.JobMemoryLimit == approved && limits.PeakJobMemoryUsed <= approved);
}
} // namespace

int wmain(int argc, wchar_t** argv) try {
    require(argc == 5 && sizeof(void*) == 8);
    const DWORD ownerPid = static_cast<DWORD>(positive(argv[1], MAXDWORD));
    const SIZE_T approved = static_cast<SIZE_T>(positive(argv[2], 9007199254740991ULL));
    const DWORD timeout = static_cast<DWORD>(positive(argv[3], 30000));
    const std::wstring nonce = argv[4];
    require(approved % 4096 == 0 && nonce.size() == 48 &&
            nonce.find_first_not_of(L"0123456789abcdef") == std::wstring::npos);
    Handle owner(OpenProcess(SYNCHRONIZE, FALSE, ownerPid));
    require(owner.h && WaitForSingleObject(owner.h, 0) == WAIT_TIMEOUT);
    std::vector<wchar_t> module(32768);
    const DWORD n = GetModuleFileNameW(nullptr, module.data(), static_cast<DWORD>(module.size()));
    require(n > 0 && n < module.size());
    const auto dir = std::filesystem::path(module.data()).parent_path();
    const auto node = dir / L"node.exe";
    const auto parser = dir / L"review-parser.cjs";
    require(dir.is_absolute() && dir.wstring().find_first_of(L"*?\"") == std::wstring::npos);

    Handle job(CreateJobObjectW(nullptr, nullptr));
    require(job.h != nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = requiredFlags;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.JobMemoryLimit = approved;
    require(SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != FALSE);

    Handle input, output;
    duplicatePipe(STD_INPUT_HANDLE, input);
    duplicatePipe(STD_OUTPUT_HANDLE, output);
    SECURITY_ATTRIBUTES sa{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    Handle discard(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_WRITE | FILE_SHARE_READ,
                                &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    require(discard.h != INVALID_HANDLE_VALUE);
    HANDLE pass[] = {input.h, output.h, discard.h};
    Attributes attrs(2);
    require(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                     pass, sizeof(pass), nullptr, nullptr) != FALSE);
    // Atomic membership. No fallback even on systems without nested job support.
    require(UpdateProcThreadAttribute(attrs.list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                     &job.h, sizeof(job.h), nullptr, nullptr) != FALSE);
    STARTUPINFOEXW start{};
    start.StartupInfo.cb = sizeof(start);
    start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    start.StartupInfo.hStdInput = input.h;
    start.StartupInfo.hStdOutput = output.h;
    start.StartupInfo.hStdError = discard.h;
    start.lpAttributeList = attrs.list;
    PROCESS_INFORMATION process{};
    std::wstring command = L"\"" + node.wstring() +
        L"\" --permission --no-addons --no-warnings \"--allow-fs-read=" + parser.wstring() +
        L"\" \"" + parser.wstring() + L"\" " + nonce;
    require(CreateProcessW(node.c_str(), command.data(), nullptr, nullptr, TRUE,
        EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW,
        nullptr, dir.c_str(), &start.StartupInfo, &process) != FALSE);
    Handle child(process.hProcess), thread(process.hThread);
    BOOL member = FALSE;
    require(IsProcessInJob(child.h, job.h, &member) && member && active(job.h) == 1);
    checkLimits(job.h, approved);
    const std::string receipt = std::string(nonce.begin(), nonce.end()) + " " +
                                std::to_string(process.dwProcessId) + " " + std::to_string(approved) + "\n";
    require(WaitForSingleObject(owner.h, 0) == WAIT_TIMEOUT);
    send("READY " + receipt);
    require(ResumeThread(thread.h) == 1);
    HANDLE wait[] = {owner.h, child.h};
    if (WaitForMultipleObjects(2, wait, FALSE, timeout) != WAIT_OBJECT_0 + 1) {
        TerminateJobObject(job.h, 71);
        return 71;
    }
    DWORD exitCode = STILL_ACTIVE;
    require(GetExitCodeProcess(child.h, &exitCode) && exitCode == 0);
    for (int i = 0; i < 50 && active(job.h) != 0; ++i) Sleep(1);
    require(active(job.h) == 0 && WaitForSingleObject(owner.h, 0) == WAIT_TIMEOUT);
    checkLimits(job.h, approved);
    send("DONE " + receipt);
    return 0;
} catch (...) {
    // Unwind closes the non-inheritable, sole job handle even on partial startup.
    return 70;
}
