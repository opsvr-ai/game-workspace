package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
)

const serviceName = "SystemHelper"
const exitEventName = `Global\ChunlvExitRequested`

// 服务自身版本。排查某台机器的看门狗是新是旧，看日志里这一行就行。
const serviceBuild = "2026-12-30.1"

// 自更新用的构建号：这两个字符串会被原样编进二进制里，
// 运行中的服务直接读「旁边那份 SystemHelper.exe」的字节，看它的构建号是不是比自己大——
// 比解析 PE 版本资源简单，也不会因为客户端包里带的还是老版本而把自己降级回有 bug 的旧版。
const serviceBuildNumber = "2026123001"

var buildTagLiteral = "CHUNLV_WATCHDOG_BUILD=2026123001" // 必须与 serviceBuildNumber 一致

// 陪玩端的安装位置（老机器的习惯，别动顺序）。
var companionSearchPaths = []string{
	`C:\Program Files\陪玩管理\陪玩管理.exe`,
	`C:\Program Files (x86)\陪玩管理\陪玩管理.exe`,
	filepath.Join(os.Getenv("LOCALAPPDATA"), `Programs\陪玩管理\陪玩管理.exe`),
	filepath.Join(os.Getenv("ProgramFiles"), `陪玩管理\陪玩管理.exe`),
	`C:\Program Files\蠢驴电竞\蠢驴电竞.exe`,
	`C:\Program Files\@chunlvcompanion-electron\蠢驴电竞.exe`,
	`C:\Program Files (x86)\@chunlvcompanion-electron\蠢驴电竞.exe`,
	`C:\Program Files (x86)\蠢驴电竞\蠢驴电竞.exe`,
	filepath.Join(os.Getenv("LOCALAPPDATA"), `Programs\蠢驴电竞\蠢驴电竞.exe`),
	filepath.Join(os.Getenv("ProgramFiles"), `蠢驴电竞\蠢驴电竞.exe`),
	filepath.Join(os.Getenv("ProgramFiles"), `@chunlvcompanion-electron\蠢驴电竞.exe`),
}

// 客服端（客服管理）的安装位置。老板 2026-09-30：客服电脑也要有看门狗，
// 否则客服端一挂就没人拉起来，更新也装不上（得等人走到电脑跟前）。
var csSearchPaths = []string{
	`C:\Program Files\客服管理\客服管理.exe`,
	`C:\Program Files (x86)\客服管理\客服管理.exe`,
	`C:\Program Files\@chunlvcs-electron\客服管理.exe`,
	`C:\Program Files (x86)\@chunlvcs-electron\客服管理.exe`,
	filepath.Join(os.Getenv("LOCALAPPDATA"), `Programs\客服管理\客服管理.exe`),
	filepath.Join(os.Getenv("ProgramFiles"), `客服管理\客服管理.exe`),
	filepath.Join(os.Getenv("ProgramFiles"), `@chunlvcs-electron\客服管理.exe`),
}

// 本机身份：这台电脑的看门狗该守哪个客户端。装机时由安装包写死
// （陪玩端 install --client=companion / 客服端 install --client=cs），
// 因为一台电脑上可能同时留着两份客户端（客服机常见：以前装过陪玩端没删干净）。
// 不认这份记录的话，客服机上的看门狗会去守那份陪玩端，客服端的更新信号
// 甚至会被解压到陪玩端目录里 —— 直接把人家的客户端换掉。
var clientKindFile = filepath.Join(updateSignalDir, "watchdog-client.txt")

const clientKindCs = "cs"
const clientKindCompanion = "companion"

func readClientKind() string {
	data, err := os.ReadFile(clientKindFile)
	if err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(string(data)))
}

func writeClientKind(kind string) {
	if kind == "" {
		return
	}
	_ = os.MkdirAll(updateSignalDir, 0755)
	_ = os.WriteFile(clientKindFile, []byte(kind), 0644)
}

// writeClientKindFromArgs 从安装命令里读身份：SystemHelper.exe install --client=cs
func writeClientKindFromArgs() {
	for _, a := range os.Args[2:] {
		if strings.HasPrefix(a, "--client=") {
			kind := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(a, "--client=")))
			if kind == clientKindCs || kind == clientKindCompanion {
				writeClientKind(kind)
				safeInfo("watchdog client kind set to " + kind)
			}
		}
	}
}

// orderedClientExeNames / orderedSearchPaths：按本机身份排优先级，另一类放在后面兜底
// （万一身份写的是客服端、这台机器上却没装客服端，还能退回陪玩端，不至于谁都不管）。
func orderedClientExeNames() []string {
	if readClientKind() == clientKindCs {
		return []string{csExeName, "陪玩管理.exe", "蠢驴电竞.exe"}
	}
	return clientExeNames
}

func orderedSearchPaths() []string {
	if readClientKind() == clientKindCs {
		return append(append([]string{}, csSearchPaths...), companionSearchPaths...)
	}
	return append(append([]string{}, companionSearchPaths...), csSearchPaths...)
}

// 客服端（客服管理）的进程名。老板 2026-09-30：客服电脑也要有看门狗，
// 否则客服端一挂就没人拉起来，更新也装不上（得等人走到电脑跟前）。
const csExeName = "客服管理.exe"

// 客户端进程名。顺序有意义：一台机器上同时装了陪玩端和客服端时优先认陪玩端
// （保持老机器的行为不变）；客服电脑上只有客服管理.exe，自然就认它。
var clientExeNames = []string{"陪玩管理.exe", "蠢驴电竞.exe", csExeName}

func isClientExe(name string) bool {
	for _, n := range clientExeNames {
		if strings.EqualFold(name, n) {
			return true
		}
	}
	return false
}

// isClientDirName 判断某个安装目录是不是「我们的」客户端目录。
// 只认名字里带 蠢驴 / 陪玩 / 客服 / chunlv / cs-electron 的目录，
// 避免把客户端解压到别的软件目录里。
func isClientDirName(name string) bool {
	lower := strings.ToLower(name)
	for _, kw := range []string{"蠢驴", "陪玩", "chunlv", "客服", "cs-electron"} {
		if strings.Contains(lower, strings.ToLower(kw)) {
			return true
		}
	}
	return false
}

// isCsDirName 判断目录名是不是客服端的安装目录。
func isCsDirName(name string) bool {
	lower := strings.ToLower(name)
	return strings.Contains(lower, "客服") || strings.Contains(lower, "cs-electron")
}

// isCsClient 判断这个「路径或目录」是不是客服端（传 exe 全路径或安装目录都行）。
// 客服端老版本装成过 客服端.exe / @chunlvcs-electron，所以 exe 名和目录名一起认。
func isCsClient(pathOrDir string) bool {
	if pathOrDir == "" {
		return false
	}
	base := filepath.Base(pathOrDir)
	if strings.EqualFold(base, csExeName) {
		return true
	}
	return isCsDirName(base)
}

// 云端整包地址：陪玩端和客服端各有自己的更新包，弄混会把别人的客户端装上来。
const cloudCompanionZipURL = "http://1.117.229.36:3001/api/agent/download/latest"
const cloudCsZipURL = "http://1.117.229.36:3001/api/agent/download/cs-zip"

func cloudClientZipFor(pathOrDir string) string {
	if isCsClient(pathOrDir) {
		return cloudCsZipURL
	}
	return cloudCompanionZipURL
}

// 本机已下好的更新包文件名也要分开：一台机器上万一先后装过两种客户端，
// 拿旧的陪玩端 zip 去更新客服端会把目录换成一个陪玩端。
func localUpdateZipName(pathOrDir string) string {
	if isCsClient(pathOrDir) {
		return "update-cs.zip"
	}
	return "update.zip"
}

func defaultClientDir(pathOrDir string) string {
	if isCsClient(pathOrDir) {
		return `C:\Program Files\客服管理`
	}
	return `C:\Program Files\陪玩管理`
}

// myClientKind：这台机器的看门狗认哪一端。装了身份记录就按它；没写（很老的机器）
// 按陪玩端 —— 老机器全是陪玩端，行为保持不变。
func myClientKind() string {
	if readClientKind() == clientKindCs {
		return clientKindCs
	}
	return clientKindCompanion
}

// kindOfClientPath 这个「路径 / 目录」属于哪一端。
func kindOfClientPath(pathOrDir string) string {
	if isCsClient(pathOrDir) {
		return clientKindCs
	}
	return clientKindCompanion
}

// zipProductKind 看整包里的文件名，判断这包是给哪一端做的。
// 只在「明确只有一端」时才给结论：两种客户端 exe 都在、或都认不出来 → 返回 ""（按老样子处理）。
// 为什么要有它：update.json 这个信号文件是两端共用的，而且**老客户端写的信号里没有产品标识**，
// 光看信号分不清这包是给谁的 —— 解压到另一端的安装目录，那一端的客户端就被换坏了。
func zipProductKind(zipPath string) string {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return ""
	}
	defer func() { _ = zr.Close() }()
	hasCs, hasCompanion := false, false
	for _, f := range zr.File {
		base := filepath.Base(f.Name)
		if strings.EqualFold(base, csExeName) {
			hasCs = true
		} else if strings.EqualFold(base, "陪玩管理.exe") || strings.EqualFold(base, "蠢驴电竞.exe") {
			hasCompanion = true
		}
	}
	if hasCs && !hasCompanion {
		return clientKindCs
	}
	if hasCompanion && !hasCs {
		return clientKindCompanion
	}
	return ""
}

// isSkippableDir 判断目录是不是我们自己的「临时/备份」目录，找客户端时必须跳过去。
// 备份目录里也躺着一份客户端 exe，被 findClient 认出来就会去拉旧版 ——
// 所以 staging / 备份 / 坏目录一律用点号开头，并且在这里统一排除。
func isSkippableDir(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasPrefix(lower, ".") ||
		strings.Contains(lower, ".bak-") ||
		strings.Contains(lower, ".broken-")
}

var (
	elog               *eventlog.Log
	clientPath         string
	clientPID          uint32 // the PID we launched — only this one counts
	restartCount       int32
	lastRestartWindow  int64
	watchedPid         int32
	launchBackoffUntil int64
	launching          int32
	stopping           int32
	exitEvent          windows.Handle
	suppressLaunch     int32
	repairLastTry      int64
	// processKillDisabled：单测专用开关（见 main_test.go），生产路径上永远是 0。
	processKillDisabled int32
	// launchDisabled：同上，单测里绝不去真的启动客户端 —— 开发机上就装着老板在用的
	// 陪玩端，测试里一次误启动就会打断他。生产路径上永远是 0。
	launchDisabled int32
	// shortcutRepairDisabled：同上。修快捷方式会**在桌面上建图标、还会删掉目标已失效的旧图标**，
	// 单测跑完只会在开发机桌面上留一个指向临时目录的白图标（2026-10-07 真踩过一次）。
	shortcutRepairDisabled int32
)

// 更新安全网 / 客户端启动健康度（2026-09-23 陈佳祺「双击图标没反应」事故之后加的）。
var (
	healthTrusted    int32 // 见过客户端写的健康标记 → 本机这套机制是通的，才敢按它回滚
	lastShortcutMs   int64
	launchAtMs       int64
	launchPid        int64
	crashCount       int32
	crashWindowStart int64
	zombieCount      int32
	lastDiagMs       int64
)

var (
	kernel32                         = windows.NewLazySystemDLL("kernel32.dll")
	wtsapi32                         = windows.NewLazySystemDLL("wtsapi32.dll")
	userenv                          = windows.NewLazySystemDLL("userenv.dll")
	procWTSGetActiveConsoleSessionId = kernel32.NewProc("WTSGetActiveConsoleSessionId")
	procWTSQueryUserToken            = wtsapi32.NewProc("WTSQueryUserToken")
	procWTSEnumerateSessionsW        = wtsapi32.NewProc("WTSEnumerateSessionsW")
	procWTSFreeMemory                = wtsapi32.NewProc("WTSFreeMemory")
	procCreateEnvironmentBlock       = userenv.NewProc("CreateEnvironmentBlock")
	procDestroyEnvironmentBlock      = userenv.NewProc("DestroyEnvironmentBlock")
)

var logDir = `C:\Program Files\SystemHelper`
var updateSignalDir = `C:\ProgramData\chunlv`
var updateSignalFile = `C:\ProgramData\chunlv\update.json`

// 看门狗「云端自更新」用的文件（见 cloudSelfUpdateCheck）。
var cloudStampFile = filepath.Join(updateSignalDir, "watchdog-cloud.json")
var cloudSkipFile = filepath.Join(updateSignalDir, "watchdog-no-selfupdate")
var cloudExeFile = filepath.Join(updateSignalDir, "SystemHelper-cloud.exe")

// 心跳文件：自愈守卫（ChunlvWatchdogGuard 计划任务）靠它判断看门狗主循环还活着。
// 主循环卡死时文件不更新，守卫超过 15 分钟就把它杀掉重来（2026-10-03）。
var heartbeatFile = filepath.Join(updateSignalDir, "watchdog-heartbeat.txt")

// writeHeartbeat 每轮盖一次时间戳。
func writeHeartbeat() {
	_ = os.WriteFile(heartbeatFile, []byte(time.Now().Format(time.RFC3339)), 0644)
}

// 上次问云端的时间（Unix 纳秒）——5 秒一轮的主循环靠它把自己限流到 30 分钟一次。
var lastCloudCheck int64

// 客户端 exe 被弄丢、而本机又没留下更新包时（新装的机器、从没更新过的机器），
// 直接从云服务器取一份完整客户端包来补齐。以前这种情况直接放弃，
// 结果就是那台电脑再也拉不起客户端 —— 用户看到的是「客户端打不开、进不去系统」。
// 具体地址看 cloudClientZipFor：陪玩端 / 客服端各有自己的整包。

// 看门狗自己的故障现场也回传云端（onboard-reports/diag/），
// 这样客户端压根起不来的机器也能远程看状态，不用再让人去那台电脑上翻目录。
const diagReportURL = "http://1.117.229.36:3001/api/agent/diag-report"
const onboardToken = "c4f1a2e7d9b8435fa6e10c7d2b9f8e34"

func writeLog(level, msg string) {
	os.MkdirAll(logDir, 0755)
	f, err := os.OpenFile(filepath.Join(logDir, "service.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s [%s] %s\n", time.Now().Format("2006-01-02 15:04:05"), level, msg)
	if fi, _ := f.Stat(); fi != nil && fi.Size() > 1024*1024 {
		f.Truncate(0)
	}
}

func safeInfo(msg string) {
	writeLog("INFO", msg)
	if elog != nil {
		elog.Info(1, msg)
	}
}
func safeWarn(msg string) {
	writeLog("WARN", msg)
	if elog != nil {
		elog.Warning(1, msg)
	}
}
func safeErr(msg string) {
	writeLog("ERR", msg)
	if elog != nil {
		elog.Error(1, msg)
	}
}

func findClient() string {
	// 本机可能「并排」装了两份客户端（旧目录改名被系统按住、只能装到旁边那份新的）。
	// 认哪个以 preferred-client.json 为准，否则永远会去拉那份动不了的旧目录。
	if p := preferredClientExe(); p != "" {
		clientPath = p
		return p
	}
	if clientPath != "" {
		if _, err := os.Stat(clientPath); err == nil {
			return clientPath
		}
		clientPath = ""
	}
	for _, p := range orderedSearchPaths() {
		exists := false
		if _, err := os.Stat(p); err == nil {
			exists = true
			clientPath = p
			safeInfo(fmt.Sprintf("Found client: %s", p))
			return p
		}
		safeInfo(fmt.Sprintf("Scan: %s exists=%v", p, exists))
	}
	for _, base := range []string{`C:\Program Files`, `C:\Program Files (x86)`} {
		entries, err := os.ReadDir(base)
		if err != nil {
			continue
		}
		// 外层先按 exe 名遍历（按本机身份排优先级），内层再找目录：
		// 客服机认客服端、陪玩机认陪玩端，另一类只做兜底。
		for _, exe := range orderedClientExeNames() {
			for _, e := range entries {
				if !e.IsDir() || isSkippableDir(e.Name()) || !isClientDirName(e.Name()) {
					continue
				}
				c := filepath.Join(base, e.Name(), exe)
				if _, err := os.Stat(c); err == nil {
					clientPath = c
					return c
				}
			}
		}
	}
	return ""
}

// NOTE: deliberately NO cleanUnpacked() here. Deleting resources/app.asar.unpacked
// permanently breaks the client: asarUnpack files (e.g. socket.io-client) are
// extracted at BUILD time by electron-builder and are NOT regenerated at runtime.
// After removal every launch of 蠢驴电竞.exe fails to load main.js and shows a
// stuck "Error" window — while the watchdog wrongly treats the live PID as healthy.

// killAllClientProcesses kills every 蠢驴电竞.exe process on the system.
// This cleans up orphan GPU/renderer children that outlive the main process.
func killAllClientProcesses() {
	// 单测里绝不真杀进程：开发机上就装着陪玩端，`go test` 会把老板那台正在跑的
	// 客户端一起杀掉（2026-09-30 被误杀过一次，还好看门狗立刻又拉起来了）。
	// 开关在 main_test.go 的 init() 里打开。
	if atomic.LoadInt32(&processKillDisabled) != 0 {
		return
	}
	for attempt := 0; attempt < 3; attempt++ {
		killed := 0
		snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
		if err != nil {
			return
		}

		var pe windows.ProcessEntry32
		pe.Size = uint32(unsafe.Sizeof(pe))

		err = windows.Process32First(snapshot, &pe)
		for err == nil {
			name := windows.UTF16PtrToString(&pe.ExeFile[0])
			if isClientExe(name) {
				pid := pe.ProcessID
				if pid != 0 && pid != 4 { // skip idle & system
					h, e := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pid)
					if e == nil {
						windows.TerminateProcess(h, 0)
						windows.CloseHandle(h)
						killed++
					}
				}
			}
			err = windows.Process32Next(snapshot, &pe)
		}
		windows.CloseHandle(snapshot)

		if killed > 0 {
			safeInfo(fmt.Sprintf("Killed %d client processes (pass %d)", killed, attempt+1))
		}
		if killed == 0 {
			return // all clean
		}
		time.Sleep(1 * time.Second) // wait for handles to release
	}
}

// fileSHA256 计算文件摘要，用来判断「旁边那份 SystemHelper.exe 是不是新的」。
func fileSHA256(p string) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Sync()
}

// selfUpdateIfNeeded 用「客户端安装目录里带的那份 SystemHelper.exe」替换服务本体。
//
// 为什么需要：陪玩端的自动更新只解压客户端目录，不会重装服务，
// 所以看门狗的修复如果不自我更新，永远到不了陪玩机器上（今天这种「误杀客户端」的 bug 就会一直复现）。
// 做法：把新版放到旁边，再把正在运行的旧版改名让位（运行中的 exe 不能覆盖但可以改名），
// 下次服务启动（重启电脑）就跑新版；换不动就原样退出，绝不动坏的顶上。
func selfUpdateIfNeeded(clientDir string) {
	if clientDir == "" {
		return
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	self = filepath.Clean(self)
	cand := filepath.Join(clientDir, "resources", "SystemHelper.exe")
	if strings.EqualFold(filepath.Clean(cand), self) {
		return
	}
	if _, err := os.Stat(cand); err != nil {
		return
	}
	candSum, err := fileSHA256(cand)
	if err != nil {
		safeWarn(fmt.Sprintf("self-update: candidate unreadable: %v", err))
		return
	}
	selfSum, err := fileSHA256(self)
	if err != nil {
		return
	}
	if bytes.Equal(candSum, selfSum) {
		return // 已是最新
	}
	// 只有「构建号更大」才换：客户端包里可能还带着老版本 SystemHelper.exe（老版本没有构建号标记），
	// 光看「文件不一样」会把自己降级回有 bug 的旧版。
	candBuild := readBuildNumber(cand)
	if candBuild == "" || candBuild <= serviceBuildNumber {
		return
	}
	// 只认 PE 头，避免把半个下载/解压文件装成服务。
	f, err := os.Open(cand)
	if err != nil {
		return
	}
	hdr := make([]byte, 2)
	_, err = io.ReadFull(f, hdr)
	f.Close()
	if err != nil || string(hdr) != "MZ" {
		safeWarn("self-update: candidate is not a PE file, skipped")
		return
	}
	newPath := self + ".new"
	if err := copyFile(cand, newPath); err != nil {
		safeWarn(fmt.Sprintf("self-update: stage new binary failed: %v", err))
		return
	}
	oldPath := self + ".old"
	_ = os.Remove(oldPath)
	if err := os.Rename(self, oldPath); err != nil {
		safeWarn(fmt.Sprintf("self-update: rename running exe failed: %v", err))
		_ = os.Remove(newPath)
		return
	}
	if err := os.Rename(newPath, self); err != nil {
		_ = os.Rename(oldPath, self) // 换不成就把旧的放回去
		safeWarn(fmt.Sprintf("self-update: swap failed, kept old binary: %v", err))
		return
	}
	safeInfo("self-update: staged new SystemHelper (takes effect on next service start)")
}

// ── 看门狗自己的「云端自更新」 ───────────────────────────────────────────────
//
// 老板 2026-09-30：「你看看还谁不是全自动的，以后都弄全自动」。
//
// 客户端自动更新只覆盖客户端目录（resources\SystemHelper.exe 是被捎带换掉的），
// 也就是说看门狗本体只能靠「客户端升一次级 + 服务重启一次」才换得掉。机器只要一直不重启、
// 客户端又一直更新不成功，看门狗就永远守在老版本上 —— 而它恰恰是负责下载 / 解压 / 拉起
// 客户端的那一环：老看门狗等于整条自动更新链断在最里面。2026-09-26 起 8 台陪玩机卡在旧版本
// 整整四天，就是栽在这里，每台都得人工登门换一次服务。
//
// 现在补上最后一环：每 30 分钟问一次云端（先只问 Last-Modified / 大小，变了才下载 9MB），
// 云端那份的构建号比自己新就把自己换掉，然后让「计划任务」把服务重启起来。
// 重启看门狗不碰正在接单的客户端（只有装客户端更新时才杀进程）。
const cloudWatchdogURL = "http://1.117.229.36:3001/uploads/SystemHelper.exe"

const cloudCheckInterval = 30 * time.Minute

// 开机后先让那一阵忙完，再开始问云端。
const cloudFirstCheckDelay = 3 * time.Minute

type cloudStamp struct {
	LastModified string `json:"lastModified"`
	Size         int64  `json:"size"`
	AppliedBuild string `json:"appliedBuild"`
	CheckedAt    string `json:"checkedAt"`
}

// cloudProbe 只取头信息，用来判断云端那份变了没有（不然每台每半小时白拉 9MB）。
func cloudProbe(url string) (string, int64, error) {
	resp, err := http.Head(url)
	if err == nil {
		defer resp.Body.Close()
		if resp.StatusCode == 200 {
			return resp.Header.Get("Last-Modified"), resp.ContentLength, nil
		}
	}
	// 有的反代不认 HEAD，退回「只取一个字节」。
	req, rerr := http.NewRequest("GET", url, nil)
	if rerr != nil {
		return "", 0, rerr
	}
	req.Header.Set("Range", "bytes=0-0")
	r2, rerr := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if rerr != nil {
		return "", 0, rerr
	}
	defer r2.Body.Close()
	_, _ = io.Copy(io.Discard, r2.Body)
	return r2.Header.Get("Last-Modified"), r2.ContentLength, nil
}

// downloadFileTo 拉一个文件到本地：先写 .part，字节数对得上、PE 头认得出，才改名到位。
// 没复用 downloadZipTo，是因为那个按「整包客户端 >10MB」卡大小，SystemHelper.exe 只有 9.3MB。
func downloadFileTo(url, dest string, minBytes int64) error {
	resp, err := http.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download status %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
		return err
	}
	tmp := dest + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	n, cerr := io.Copy(f, resp.Body)
	serr := f.Sync()
	f.Close()
	if cerr != nil {
		_ = os.Remove(tmp)
		return cerr
	}
	if serr != nil {
		_ = os.Remove(tmp)
		return serr
	}
	if resp.ContentLength > 0 && n != resp.ContentLength {
		_ = os.Remove(tmp)
		return fmt.Errorf("download truncated: got %d of %d bytes", n, resp.ContentLength)
	}
	if n < minBytes {
		_ = os.Remove(tmp)
		return fmt.Errorf("downloaded file too small: %d bytes", n)
	}
	fh, err := os.Open(tmp)
	if err != nil {
		_ = os.Remove(tmp)
		return err
	}
	hdr := make([]byte, 2)
	_, herr := io.ReadFull(fh, hdr)
	fh.Close()
	if herr != nil || string(hdr) != "MZ" {
		_ = os.Remove(tmp)
		return fmt.Errorf("downloaded file is not a PE binary")
	}
	return os.Rename(tmp, dest)
}

// stageSelfReplace 用刚下载的那份替换服务本体。运行中的 exe 不能覆盖但可以改名，
// 所以还是「旧版让位、新版顶上」；换不成就把旧的放回去，绝不留一个半截服务。
func stageSelfReplace(cand string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	self = filepath.Clean(self)
	newPath := self + ".new"
	if err := copyFile(cand, newPath); err != nil {
		return fmt.Errorf("stage: %w", err)
	}
	oldPath := self + ".old"
	_ = os.Remove(oldPath)
	if err := os.Rename(self, oldPath); err != nil {
		_ = os.Remove(newPath)
		return fmt.Errorf("rename running exe: %w", err)
	}
	if err := os.Rename(newPath, self); err != nil {
		_ = os.Rename(oldPath, self)
		return fmt.Errorf("swap: %w", err)
	}
	return nil
}

// cleanupSelfUpdateLeftovers 清掉换自己留下的 .old / .new（换成功就没用了）。
func cleanupSelfUpdateLeftovers() {
	self, err := os.Executable()
	if err != nil {
		return
	}
	self = filepath.Clean(self)
	_ = os.Remove(self + ".new")
	_ = os.Remove(self + ".old")
}

// runHidden 跑一个不弹黑窗的外部命令。
func runHidden(name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// scheduleSelfRestart：把自己换掉之后，得让服务真的跑起来。光换文件、等下次开机才生效，
// 对一台常年不关机的陪玩电脑就等于永远不生效。所以交给「计划任务」来做 ——
// 它是系统计划的，不属于我们服务进程：我们 sc stop 把自己停了，它照样能把服务拉起来。
func scheduleSelfRestart(build string) {
	logPath := filepath.Join(updateSignalDir, "watchdog-restart.log")
	cmdPath := filepath.Join(updateSignalDir, "watchdog-restart.cmd")
	// 换掉自己之后要真的把服务拉起来。2026-10-03 真机实测修正两处：
	//   ① 停旧进程用 taskkill /f：卡死的服务根本收不到 sc stop（控制通道跟主循环一起卡住），
	//      只会白等到超时；taskkill 是内核直接收尸，停不掉也能停掉。
	//   ② 拉起方式：schtasks /Run 在这批机器上报「无法启动 ChunlvWatchdogRestart」，
	//      所以改成「定在未来两分钟的 ONCE 任务」，由计划任务服务按时间自己触发。
	body := "@echo off\r\n" +
		"echo ==== restart for watchdog " + build + " ==== >> \"" + logPath + "\"\r\n" +
		"taskkill /f /im SystemHelper.exe >> \"" + logPath + "\" 2>&1\r\n" +
		"ping -n 6 127.0.0.1 >nul\r\n" +
		"sc start " + serviceName + " >> \"" + logPath + "\" 2>&1\r\n" +
		"ping -n 12 127.0.0.1 >nul\r\n" +
		"sc query " + serviceName + " >> \"" + logPath + "\" 2>&1\r\n"
	if err := os.WriteFile(cmdPath, []byte(body), 0644); err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: write restart script failed: %v", err))
		return
	}
	const task = "ChunlvWatchdogRestart"
	_, _ = runHidden("schtasks", "/Delete", "/TN", task, "/F")
	// 定时定在未来两分钟（截到分钟后仍然是未来）：不依赖 /Run 能不能成功。
	st := time.Now().Add(2 * time.Minute).Format("15:04")
	if out, err := runHidden("schtasks", "/Create", "/TN", task, "/TR", cmdPath, "/SC", "ONCE", "/ST", st, "/RU", "SYSTEM", "/RL", "HIGHEST", "/F"); err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: create restart task failed: %v %s", err, out))
		return
	}
	// 顺手 /Run 一次：能立刻起就立刻起；这批机器上它经常报错，所以不靠它，靠上面那个定时。
	if out, err := runHidden("schtasks", "/Run", "/TN", task); err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: run restart task failed（等 %s 定时触发）: %v %s", st, err, out))
	} else {
		safeInfo("cloud self-update: restart task launched")
	}
}

// cloudSelfUpdateCheck 由主循环每 5 秒叫一次，内部限流到 30 分钟一次。
func cloudSelfUpdateCheck() {
	if serviceBuildNumber == "" {
		return // 构建号标记坏了，别乱换自己
	}
	if _, err := os.Stat(cloudSkipFile); err == nil {
		return // 本机被人工关掉了自更新（排障用），别硬来
	}
	now := time.Now()
	if now.UnixNano()-atomic.LoadInt64(&lastCloudCheck) < int64(cloudCheckInterval) {
		return
	}
	// 正在给客户端装更新（或有一份更新还没验证完）：这时候重启服务会打断它，下一轮再说。
	if _, err := os.Stat(updateSignalFile); err == nil {
		return
	}
	if _, err := os.Stat(pendingUpdateFile); err == nil {
		return
	}
	atomic.StoreInt64(&lastCloudCheck, now.UnixNano())

	lm, size, err := cloudProbe(cloudWatchdogURL)
	if err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: probe failed: %v", err))
		return
	}
	var stamp cloudStamp
	_ = readJSONFile(cloudStampFile, &stamp)
	conclusive := lm != "" || size > 0
	if conclusive {
		if lm != "" && lm == stamp.LastModified && size == stamp.Size {
			return // 云端那份没动过，不用再拉
		}
	} else if stamp.CheckedAt != "" {
		// 头信息取不出来（反代不吃 HEAD / Range）：那就最多 6 小时拉一次，别把带宽吃光。
		if ts, perr := time.Parse(time.RFC3339, stamp.CheckedAt); perr == nil && now.Sub(ts) < 6*time.Hour {
			return
		}
	}
	if err := downloadFileTo(cloudWatchdogURL, cloudExeFile, 3<<20); err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: download failed: %v", err))
		return
	}
	stamp.LastModified, stamp.Size, stamp.CheckedAt = lm, size, now.Format(time.RFC3339)
	candBuild := readBuildNumber(cloudExeFile)
	if candBuild == "" || candBuild <= serviceBuildNumber {
		// 云端那份不比本机新（或者没带构建号）：记下来，省得反复下载。
		_ = writeJSONFile(cloudStampFile, stamp)
		return
	}
	if err := stageSelfReplace(cloudExeFile); err != nil {
		safeWarn(fmt.Sprintf("cloud self-update: swap failed: %v", err))
		_ = writeJSONFile(cloudStampFile, stamp)
		return
	}
	stamp.AppliedBuild = candBuild
	_ = writeJSONFile(cloudStampFile, stamp)
	safeInfo(fmt.Sprintf("cloud self-update: %s → %s 已就位，准备重启服务", serviceBuildNumber, candBuild))
	reportDiag("watchdog-selfupdate", serviceStateDiag(fmt.Sprintf("from=%s\nto=%s", serviceBuildNumber, candBuild)))
	scheduleSelfRestart(candBuild)
}

// readBuildNumber 在二进制里找 CHUNLV_WATCHDOG_BUILD=<数字> 标记，找不到返回空串。
func readBuildNumber(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return parseBuildNumber(data)
}

// 2026-10-01 事故根因：源码里除了真正的构建号标记，还有一份「标记本身」的字符串常量
// （[]byte("CHUNLV_WATCHDOG_BUILD=") 里的那半截），它排在真标记前面，后面跟的不是数字。
// 老实现只取第一个匹配，于是这里永远返回空串 → cloudSelfUpdateCheck 认为
// 「云端那份没带构建号」直接 return，全网看门狗从来没自己升过级。
// 现在遍历所有匹配，跳过数字为空的，取数字最长的那一个（同长取最后的）。
// buildTagMask 是构建号标记的变形：中间那个字符故意写成 x，运行时再换回下划线。
//
// 2026-10-01 事故根因：老看门狗用「取第一个匹配」的写法，而源码里那份「标记常量」
// 会比真正的构建号标记先出现在二进制里、后面又不是数字，于是它一口咬定
// 「云端那份没带构建号」直接不升级 —— 全网看门狗从来没自己升过级。
// 现在把标记做成运行时拼出来的，二进制里就只剩真正的标记一处，
// 连老版本看门狗也能读懂、能自己升上来。
const buildTagMask = "CHUNLV_WATCHDOGxBUILD="

func buildTagMarker() string { return strings.Replace(buildTagMask, "x", "_", 1) }

func parseBuildNumber(data []byte) string {
	marker := buildTagMarker()
	best := ""
	pos := 0
	for {
		idx := bytes.Index(data[pos:], []byte(marker))
		if idx < 0 {
			break
		}
		start := pos + idx + len(marker)
		rest := data[start:]
		end := 0
		for end < len(rest) && rest[end] >= '0' && rest[end] <= '9' {
			end++
		}
		if end > 0 && end >= len(best) {
			best = string(rest[:end])
		}
		pos = start
	}
	return best
}

// ensureUpdateDir 创建更新信号目录并授予 Everyone 写权限，让普通权限的陪玩端也能写入。
func ensureUpdateDir() {
	if err := os.MkdirAll(updateSignalDir, 0755); err != nil {
		safeWarn(fmt.Sprintf("mkdir update dir failed: %v", err))
		return
	}
	_ = exec.Command("icacls", updateSignalDir, "/grant", "Everyone:(OI)(CI)F", "/T").Run()
}

// ── 更新安全网（2026-09-23）──────────────────────────────────────────────────
// 事故：2026-09-22 17:25 陈佳祺那台机器自动更新到 1.0.20260926 之后就再没起来，
// 陪玩那边看到的就是「双击桌面图标没反应」。
// 老流程把 zip 逐文件直接覆盖进正在用的安装目录，写失败只记一条 warn 还继续，
// 装到一半也算「更新成功」，然后把客户端拉起来 —— 一旦半新半旧，这台机器上就再也
// 没有能跑起来的客户端，而且服务端一条日志都没有，只能靠人去现场翻目录。
// 现在改成：解压到旁边的临时目录 → 校验 → 整个目录换过去（旧的留成备份）→
// 等客户端自己写「我起来了」（client-healthy.json）→ 等不到就整目录回滚、拉回旧版，
// 并把这个版本拉黑，免得客户端每 30 分钟又把自己更新坏一次。

type updateRequest struct {
	URL       string `json:"url"`
	LocalPath string `json:"localPath"`
	Version   string `json:"version"`
	// Kind：写信号的那一端（companion / cs），2026-10-07 加。
	// 老客户端不写这个字段（空串）—— 空串按老样子处理，保证兼容。
	Kind string `json:"kind"`
}

// pendingUpdate 记录这次换上了什么、旧目录备份在哪，回滚时要用。
type pendingUpdate struct {
	Version     string `json:"version"`
	DestDir     string `json:"destDir"`
	ExePath     string `json:"exePath"`
	BackupDir   string `json:"backupDir"`
	PreviousDir string `json:"previousDir"`
	ApplyAt     int64  `json:"applyAt"`  // unix ms
	Deadline    int64  `json:"deadline"` // unix ms
}

// clientHealth 是陪玩端启动成功后写的：版本、exe 路径、时刻（unix ms）。
type clientHealth struct {
	Version string `json:"version"`
	ExePath string `json:"exePath"`
	At      int64  `json:"at"`
}

var (
	pendingUpdateFile   = filepath.Join(updateSignalDir, "pending-update.json")
	healthyFile         = filepath.Join(updateSignalDir, "client-healthy.json")
	blockedFile         = filepath.Join(updateSignalDir, "blocked-versions.json")
	preferredClientFile = filepath.Join(updateSignalDir, "preferred-client.json")
)

// 更新后等客户端自报健康的时限（慢机器 + 杀毒扫描也够）。
const healthDeadline = 5 * time.Minute

func readJSONFile(p string, v any) bool {
	data, err := os.ReadFile(p)
	if err != nil {
		return false
	}
	return json.Unmarshal(data, v) == nil
}

func writeJSONFile(p string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return os.WriteFile(p, data, 0644)
}

// isVersionBlocked：这个版本在这台机器上试过、把客户端搞坏、已经回滚掉。
// 回滚之后客户端还是旧版，每 30 分钟又会来要更新，所以客户端和看门狗两头都认这份名单。
func isVersionBlocked(v string) bool {
	if v == "" {
		return false
	}
	m := map[string]string{}
	if !readJSONFile(blockedFile, &m) {
		return false
	}
	_, ok := m[v]
	return ok
}

func blockVersion(v, reason string) {
	if v == "" {
		return
	}
	m := map[string]string{}
	_ = readJSONFile(blockedFile, &m)
	m[v] = time.Now().Format("2006-01-02 15:04:05") + " " + reason
	_ = writeJSONFile(blockedFile, m)
	safeWarn(fmt.Sprintf("version %s blocked on this machine: %s", v, reason))
}

// pendingBackupBase 返回「正要回滚的那份备份」的目录名，清理旧备份时不能删到它。
func pendingBackupBase() string {
	var p pendingUpdate
	if readJSONFile(pendingUpdateFile, &p) && p.BackupDir != "" {
		return filepath.Base(p.BackupDir)
	}
	return ""
}

// cleanupStaleDirs 只留最近一份备份，顺手清掉解压到一半留下的 staging 目录。
func cleanupStaleDirs() {
	keep := pendingBackupBase()
	if p := findClient(); p != "" {
		dir := filepath.Dir(p)
		cleanupBackups(filepath.Dir(dir), dir, keep)
		cleanupSideBySide(dir)
	}
	for _, base := range []string{`C:\Program Files`, `C:\Program Files (x86)`} {
		entries, err := os.ReadDir(base)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !strings.HasPrefix(e.Name(), ".chunlv-new-") {
				continue
			}
			full := filepath.Join(base, e.Name())
			if fi, err := os.Stat(full); err == nil && time.Since(fi.ModTime()) > 2*time.Hour {
				safeInfo("removing stale staging dir " + full)
				_ = os.RemoveAll(full)
			}
		}
	}
}

func cleanupBackups(parent, destDir, keep string) {
	entries, err := os.ReadDir(parent)
	if err != nil {
		return
	}
	prefix := filepath.Base(destDir) + ".bak-"
	var stale []string
	for _, e := range entries {
		n := e.Name()
		if n == keep {
			continue
		}
		if strings.HasPrefix(n, prefix) || strings.HasPrefix(n, ".chunlv-broken-") {
			stale = append(stale, n)
		}
	}
	sort.Strings(stale)
	for _, n := range stale {
		safeInfo("removing old backup dir " + n)
		_ = os.RemoveAll(filepath.Join(parent, n))
	}
}

func downloadZipTo(url, dest string) error {
	safeInfo("Downloading update: " + url)
	resp, err := http.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("download status %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
		return err
	}
	tmp := dest + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	n, cerr := io.Copy(f, resp.Body)
	serr := f.Sync()
	f.Close()
	if cerr != nil {
		_ = os.Remove(tmp)
		return cerr
	}
	if serr != nil {
		_ = os.Remove(tmp)
		return serr
	}
	if resp.ContentLength > 0 && n != resp.ContentLength {
		_ = os.Remove(tmp)
		return fmt.Errorf("download truncated: got %d of %d bytes", n, resp.ContentLength)
	}
	if n < 10<<20 {
		_ = os.Remove(tmp)
		return fmt.Errorf("downloaded package too small: %d bytes", n)
	}
	return os.Rename(tmp, dest)
}

// verifyZipPackage 完整读取压缩包内每个文件并校验 CRC（不写盘）。
// 用于在杀客户端 / 覆盖安装之前确认更新包真的可用：以前只看文件大小 >10MB，坏包也会被拿去解压，
// 解压失败后又重拉客户端，形成每 30 分钟一轮的闪退循环和托盘幽灵图标。
func verifyZipPackage(zipPath string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("open zip: %w", err)
	}
	defer zr.Close()
	files := 0
	for _, zf := range zr.File {
		if zf.FileInfo().IsDir() {
			continue
		}
		rc, err := zf.Open()
		if err != nil {
			return fmt.Errorf("open %s: %w", zf.Name, err)
		}
		_, cerr := io.Copy(io.Discard, rc)
		rc.Close()
		if cerr != nil {
			return fmt.Errorf("verify %s: %w", zf.Name, cerr)
		}
		files++
	}
	if files == 0 {
		return fmt.Errorf("zip has no files")
	}
	return nil
}

// resolveZip 给出一份「已经躺在本地、通过 CRC 校验、可以直接解压」的更新包；本地包坏了就删掉重新下载。
func resolveZip(url, localPath string) (string, error) {
	if localPath != "" {
		if fi, err := os.Stat(localPath); err == nil && fi.Size() > 10<<20 {
			if verr := verifyZipPackage(localPath); verr == nil {
				return localPath, nil
			} else {
				safeWarn(fmt.Sprintf("local package %s is corrupt (%v) — removing and downloading a fresh copy", localPath, verr))
				_ = os.Remove(localPath)
			}
		}
		safeWarn(fmt.Sprintf("local package %s unusable — downloading instead", localPath))
	}
	dest := filepath.Join(updateSignalDir, "update-download.zip")
	_ = os.Remove(dest)
	if err := downloadZipTo(url, dest); err != nil {
		return "", err
	}
	if err := verifyZipPackage(dest); err != nil {
		_ = os.Remove(dest)
		return "", fmt.Errorf("downloaded package is corrupt: %w", err)
	}
	return dest, nil
}

// localZipOrCloud 优先用本机已经下好的整包（省流量、断网也能自愈），没有就回云端拉。
func localZipOrCloud(pathOrDir string) string {
	p := filepath.Join(updateSignalDir, localUpdateZipName(pathOrDir))
	if fi, err := os.Stat(p); err == nil && fi.Size() > 10<<20 {
		return p
	}
	return cloudClientZipFor(pathOrDir)
}

// extractZipTo 把 zip 完整解压到 stagingDir。任何一步失败都直接报错：
// 每个文件都要写全（字节数对得上，CRC 由 zip 包自己校验），不允许多半个文件就往下走。
func extractZipTo(zipPath, stagingDir string) error {
	if err := os.RemoveAll(stagingDir); err != nil {
		return fmt.Errorf("clear staging dir: %w", err)
	}
	if err := os.MkdirAll(stagingDir, 0755); err != nil {
		return fmt.Errorf("create staging dir: %w", err)
	}
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("open zip: %w", err)
	}
	defer zr.Close()
	files := 0
	for _, zf := range zr.File {
		rel := zf.Name
		if strings.HasPrefix(rel, "win-unpacked/") {
			rel = strings.TrimPrefix(rel, "win-unpacked/")
		}
		if rel == "" || strings.HasSuffix(rel, "/") {
			continue
		}
		dst := filepath.Join(stagingDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			return fmt.Errorf("mkdir for %s: %w", rel, err)
		}
		rc, err := zf.Open()
		if err != nil {
			return fmt.Errorf("open %s in zip: %w", rel, err)
		}
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
		if err != nil {
			rc.Close()
			return fmt.Errorf("create %s: %w", rel, err)
		}
		n, cerr := io.Copy(out, rc) // 读到底会校验 zip CRC，坏包在这里就报错
		serr := out.Sync()
		out.Close()
		rc.Close()
		if cerr != nil {
			return fmt.Errorf("write %s: %w", rel, cerr)
		}
		if serr != nil {
			return fmt.Errorf("flush %s: %w", rel, serr)
		}
		if uint64(n) != zf.UncompressedSize64 {
			return fmt.Errorf("short write %s: got %d want %d", rel, n, zf.UncompressedSize64)
		}
		files++
	}
	if files < 10 {
		return fmt.Errorf("zip looks empty (%d files)", files)
	}
	return nil
}

// verifyStagingDir 确认解压出来的是「一份能跑的客户端」：入口 asar 在、客户端 exe 在。
func verifyStagingDir(dir string) (string, error) {
	asar := filepath.Join(dir, "resources", "app.asar")
	afi, aerr := os.Stat(asar)
	if aerr != nil {
		return "", fmt.Errorf("staged resources/app.asar missing")
	}
	for _, n := range clientExeNames {
		p := filepath.Join(dir, n)
		fi, err := os.Stat(p)
		if err != nil || fi.Size() <= 10<<20 {
			continue
		}
		// 陪玩端的 app.asar 里带着 socket.io，60 多 MB；客服端只有三个脚本，30 多 KB。
		// 所以阈值按客户端类型给 —— 一刀切 1MB 会把客服端的更新包判成坏包（永远更新不了）。
		minAsar := int64(1 << 20)
		if isCsClient(p) {
			minAsar = 8 << 10
		}
		if afi.Size() < minAsar {
			return "", fmt.Errorf("staged resources/app.asar too small (%d bytes)", afi.Size())
		}
		return p, nil
	}
	return "", fmt.Errorf("staged install has no client exe")
}

// applyUpdateAtomic 原子更新：解压到旁边的临时目录 → 校验 → 整个目录换过去。
// 任何一步失败，正在用的安装目录都保持原样 —— 这是「更新把客户端搞没」的根治点。
func applyUpdateAtomic(destDir, zipPath, version string) (string, error) {
	if destDir == "" {
		return "", fmt.Errorf("no install dir")
	}
	parent := filepath.Dir(destDir)
	staging := filepath.Join(parent, ".chunlv-new-"+time.Now().Format("20060102-150405"))
	if err := extractZipTo(zipPath, staging); err != nil {
		_ = os.RemoveAll(staging)
		return "", err
	}
	exe, err := verifyStagingDir(staging)
	if err != nil {
		_ = os.RemoveAll(staging)
		return "", err
	}
	backup := ""
	if _, err := os.Stat(destDir); err == nil {
		cleanupBackups(parent, destDir, pendingBackupBase())
		backup = destDir + ".bak-" + time.Now().Format("20060102-150405")
		// 改名前再确认一次「没有客户端还在占着这个目录」：抢单/重启客户端的时机是随机的，
		// 以前只在这里之前杀过一次进程，中间只要客户端又被拉起来，改名就一定被拒。
		killAllClientProcesses()
		waitNoClientProcess(10 * time.Second)
		if err := renameWithRetry(destDir, backup); err != nil {
			return installSideBySide(destDir, staging, zipPath, version, err)
		}
	}
	if err := os.Rename(staging, destDir); err != nil {
		if backup != "" {
			_ = os.Rename(backup, destDir) // 放回去，绝不给机器留一个空目录
		}
		_ = os.RemoveAll(staging)
		return "", fmt.Errorf("move new install into place: %w", err)
	}
	// exe 路径要按「换完之后」的目录重算：verifyStagingDir 返回的是临时目录里的路径，
	// 拿它写进 pending 会导致每次更新都判成「没等到健康标记」而白白回滚一次。
	exe = filepath.Join(destDir, filepath.Base(exe))
	// 旧标记先删掉：只有「这次更新之后」客户端新写的标记才算数。
	_ = os.Remove(healthyFile)
	_ = writeJSONFile(pendingUpdateFile, pendingUpdate{
		Version:   version,
		DestDir:   destDir,
		ExePath:   exe,
		BackupDir: backup,
		ApplyAt:   time.Now().UnixMilli(),
		Deadline:  time.Now().Add(healthDeadline).UnixMilli(),
	})
	clientPath = ""
	clientPID = 0
	atomic.StoreInt64(&launchPid, 0)
	return exe, nil
}

// renameWithRetry 改目录名前多退几步：杀毒软件/资源管理器/残留句柄经常晚半秒才松开，
// 一次失败就放弃的话，这台机器以后再也更新不了（而且日志里看不出原因）。
func renameWithRetry(from, to string) error {
	var err error
	for i := 0; i < 5; i++ {
		if err = os.Rename(from, to); err == nil {
			return nil
		}
		safeWarn(fmt.Sprintf("rename %s -> %s failed (%v), retry %d", from, to, err, i+1))
		time.Sleep(1200 * time.Millisecond)
	}
	return err
}

// ── 并排安装（2026-09-30）────────────────────────────────────────────────────
// 有些机器上「整个安装目录改名」是**永远**被拒的：报的是 Access is denied，而且被按住的是
// 目录本身 —— 同一个目录里的文件却读写自如（2026-09-24 修机时在 3 台机上实测过）。
// 这种机器上原来的原子更新会一直失败：客户端每半小时来要一次更新，看门狗每次都卡在
// 「把旧目录改名让位」，机器就永远停在老版本上 —— 2026-09-26 起 8 台陪玩机就是这么
// 卡住的（服务器上刷了 200 多条 update-failed，客户端版本全是 60930/60931）。
// 现在遇到这种目录不再硬碰硬：新版解到旁边的「陪玩管理-v<版本>」目录，写上
// preferred-client.json 指过去，旧目录一个字节都不动。以后更新就更新这一份新的
// （那是我们自己建的普通目录，不会再犯这个毛病）；真装坏了，把指针一删就回到旧目录。

type preferredClient struct {
	ExePath string `json:"exePath"`
	Dir     string `json:"dir"`
	Version string `json:"version"`
	At      int64  `json:"at"` // unix ms
}

// preferredClientExe 读「本机现在该跑哪一份客户端」。指向的那份已经不在了就作废。
func preferredClientExe() string {
	var p preferredClient
	if !readJSONFile(preferredClientFile, &p) || p.ExePath == "" {
		return ""
	}
	if _, err := os.Stat(p.ExePath); err != nil {
		safeWarn("preferred client is gone — falling back to the default install dir: " + p.ExePath)
		_ = os.Remove(preferredClientFile)
		return ""
	}
	return p.ExePath
}

// altInstallDir 算出并排安装用的目录名：和旧目录同一个父目录下的「<名字>-v<版本>」。
func altInstallDir(destDir, version string) string {
	parent := filepath.Dir(destDir)
	base := filepath.Base(destDir)
	if i := strings.LastIndex(base, "-v"); i > 0 && isVersionTag(base[i+2:]) {
		base = base[:i]
	}
	tag := version
	if !isVersionTag(tag) {
		tag = time.Now().Format("20060102150405")
	}
	return filepath.Join(parent, base+"-v"+tag)
}

func isVersionTag(s string) bool {
	if s == "" || len(s) > 40 {
		return false
	}
	for _, r := range s {
		ok := (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || r == '.' || r == '-'
		if !ok {
			return false
		}
	}
	return true
}

// installSideBySide 在旧目录旁边装一份新的，并把「以后跑哪一份」指过去。
// 旧目录保持原样（它多半根本动不了），所以这一步天然可回滚：删掉指针就回去了。
func installSideBySide(destDir, staging, zipPath, version string, cause error) (string, error) {
	alt := altInstallDir(destDir, version)
	safeWarn(fmt.Sprintf("cannot move install dir aside (%v) — installing side-by-side into %s", cause, alt))
	if err := os.RemoveAll(alt); err != nil {
		_ = os.RemoveAll(staging)
		return "", fmt.Errorf("move current install aside: %w (and cannot clear %s: %v)", cause, alt, err)
	}
	if err := os.Rename(staging, alt); err != nil {
		// 同一块盘上的改名也会被拒（少见）→ 老老实实再解一份到目标目录。
		safeWarn(fmt.Sprintf("side-by-side rename failed (%v) — extracting directly into %s", err, alt))
		if err2 := extractZipTo(zipPath, alt); err2 != nil {
			_ = os.RemoveAll(staging)
			return "", fmt.Errorf("move current install aside: %w (side-by-side install failed: %v)", cause, err2)
		}
		_ = os.RemoveAll(staging)
	}
	exe, err := verifyStagingDir(alt)
	if err != nil {
		return "", fmt.Errorf("move current install aside: %w (side-by-side verify failed: %v)", cause, err)
	}
	exe = filepath.Join(alt, filepath.Base(exe))
	_ = os.Remove(healthyFile)
	_ = writeJSONFile(preferredClientFile, preferredClient{
		ExePath: exe,
		Dir:     alt,
		Version: version,
		At:      time.Now().UnixMilli(),
	})
	_ = writeJSONFile(pendingUpdateFile, pendingUpdate{
		Version:     version,
		DestDir:     alt,
		ExePath:     exe,
		PreviousDir: destDir,
		ApplyAt:     time.Now().UnixMilli(),
		Deadline:    time.Now().Add(healthDeadline).UnixMilli(),
	})
	clientPath = ""
	clientPID = 0
	atomic.StoreInt64(&launchPid, 0)
	return exe, nil
}

// cleanupSideBySide 清掉同一族里已经不用了的「-v 目录」，别让版本目录越堆越多。
// 只删得动的；被占着删不掉的留着（下次再说），刚装的那份留着当回滚目标。
func cleanupSideBySide(dir string) {
	base := filepath.Base(dir)
	if i := strings.LastIndex(base, "-v"); i > 0 && isVersionTag(base[i+2:]) {
		base = base[:i]
	}
	prefix := base + "-v"
	parent := filepath.Dir(dir)
	entries, err := os.ReadDir(parent)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() || e.Name() == filepath.Base(dir) || !strings.HasPrefix(e.Name(), prefix) {
			continue
		}
		if !isVersionTag(strings.TrimPrefix(e.Name(), prefix)) {
			continue
		}
		full := filepath.Join(parent, e.Name())
		if fi, err := os.Stat(full); err == nil && time.Since(fi.ModTime()) < 24*time.Hour {
			continue
		}
		safeInfo("removing unused client copy " + full)
		_ = os.RemoveAll(full)
	}
}

// waitNoClientProcess 等到这台机器上一个客户端进程都不剩（最多等 d）。
// 客户端还在跑的时候改目录名一定被拒 —— 改名之前必须确认它真的退了。
func waitNoClientProcess(d time.Duration) {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if findAnyClientPID() == 0 {
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
	if pid := findAnyClientPID(); pid != 0 {
		safeWarn(fmt.Sprintf("client pid=%d is still running — the install dir may stay locked", pid))
	}
}

// healthMatches：客户端有没有在这次更新之后、以这个版本、从这个 exe 自报健康。
func healthMatches(p *pendingUpdate) bool {
	var h clientHealth
	if !readJSONFile(healthyFile, &h) {
		return false
	}
	if h.At < p.ApplyAt-10000 {
		return false
	}
	if p.Version != "" && h.Version != "" && !strings.EqualFold(h.Version, p.Version) {
		return false
	}
	if p.ExePath != "" && h.ExePath != "" && !strings.EqualFold(filepath.Clean(h.ExePath), filepath.Clean(p.ExePath)) {
		return false
	}
	return true
}

// rollbackUpdate 把安装目录整个换回更新前那一份，并拉黑这个版本。
func rollbackUpdate(p *pendingUpdate, why string) bool {
	safeWarn(fmt.Sprintf("update to %q looks broken (%s) — rolling back", p.Version, why))
	killAllClientProcesses()
	time.Sleep(1500 * time.Millisecond)
	restored := false
	if p.BackupDir != "" {
		if _, err := os.Stat(p.BackupDir); err != nil {
			safeWarn("rollback: backup dir is gone: " + p.BackupDir)
		} else {
			broken := filepath.Join(filepath.Dir(p.DestDir), ".chunlv-broken-"+time.Now().Format("20060102-150405"))
			if err := os.Rename(p.DestDir, broken); err != nil {
				safeErr(fmt.Sprintf("rollback: cannot move broken install aside: %v", err))
			} else if err := os.Rename(p.BackupDir, p.DestDir); err != nil {
				_ = os.Rename(broken, p.DestDir)
				safeErr(fmt.Sprintf("rollback: cannot restore backup: %v", err))
			} else {
				_ = os.RemoveAll(broken)
				restored = true
				safeInfo("rollback done — the previous client is back in place")
			}
		}
	} else if p.PreviousDir != "" {
		// 并排安装：旧目录从头到尾没被动过，把指针摘掉就等于回滚了。
		_ = os.Remove(preferredClientFile)
		if !strings.EqualFold(filepath.Clean(p.DestDir), filepath.Clean(p.PreviousDir)) {
			_ = os.RemoveAll(p.DestDir)
		}
		restored = true
		safeInfo("rollback done — back to the original install dir " + p.PreviousDir)
	}
	blockVersion(p.Version, why)
	_ = os.Remove(pendingUpdateFile)
	_ = os.Remove(healthyFile)
	clientPath = ""
	clientPID = 0
	atomic.StoreInt64(&launchPid, 0)
	reportDiag("rollback", serviceStateDiag(fmt.Sprintf("version=%s\nreason=%s\nrestored=%v", p.Version, why, restored)))
	return restored
}

// checkUpdateHealth 每轮跑一次：更新后等客户端自报健康，等不到就整目录回滚。
func checkUpdateHealth() {
	var probe clientHealth
	if readJSONFile(healthyFile, &probe) {
		if atomic.CompareAndSwapInt32(&healthTrusted, 0, 1) {
			safeInfo("client health marker seen — update rollback is armed on this machine")
		}
	}
	var p pendingUpdate
	if !readJSONFile(pendingUpdateFile, &p) {
		return
	}
	if p.DestDir == "" {
		_ = os.Remove(pendingUpdateFile)
		return
	}
	if healthMatches(&p) {
		safeInfo(fmt.Sprintf("update to %s verified healthy", p.Version))
		if p.BackupDir != "" {
			_ = os.RemoveAll(p.BackupDir)
		}
		_ = os.Remove(pendingUpdateFile)
		return
	}
	if time.Now().UnixMilli() < p.Deadline {
		return
	}
	if atomic.LoadInt32(&healthTrusted) == 0 {
		// 本机从来没见过客户端的健康标记（老版本客户端没有这个功能）→ 判断不了就别乱动，
		// 只把时限往后挪；等这台机器升到带标记的版本之后，才开始按它回滚。
		p.Deadline = time.Now().Add(healthDeadline).UnixMilli()
		_ = writeJSONFile(pendingUpdateFile, p)
		return
	}
	if !rollbackUpdate(&p, fmt.Sprintf("no health marker for %s within %s", p.Version, healthDeadline)) {
		repairClientInstall("update broken and there is no backup to roll back to", p.DestDir)
	}
	maybeLaunchClient()
}

// bumpCrash 统计「刚拉起就死」。短时间内反复死 → 这份安装是坏的，整包重装。
func bumpCrash() {
	now := time.Now().UnixMilli()
	if now-atomic.LoadInt64(&crashWindowStart) > 10*60*1000 {
		atomic.StoreInt32(&crashCount, 0)
		atomic.StoreInt64(&crashWindowStart, now)
	}
	n := atomic.AddInt32(&crashCount, 1)
	if n >= 3 {
		atomic.StoreInt32(&crashCount, 0)
		repairClientInstall(fmt.Sprintf("client died right after launch %d times", n), "")
	}
}

// checkLaunchOutcome 看「刚拉起那次」的结果：
// 进程很快就没了 → 算一次崩溃；活着却一直不自报健康（本机认这套标记时）→ 算僵尸，同样重装。
func checkLaunchOutcome() {
	pid := uint32(atomic.LoadInt64(&launchPid))
	if pid == 0 {
		return
	}
	if pid != clientPID {
		atomic.StoreInt64(&launchPid, 0)
		return
	}
	at := atomic.LoadInt64(&launchAtMs)
	elapsed := time.Since(time.UnixMilli(at))
	if !processExists(pid) {
		atomic.StoreInt64(&launchPid, 0)
		if elapsed >= 30*time.Second {
			return
		}
		// 开机时「服务的启动」和「客户端自己的登录项」会同时拉起客户端，
		// 抢不到单实例锁的那个进程立刻退出 —— 机器上还有活着的客户端就不算坏。
		if other := findAnyClientPID(); other != 0 && other != pid {
			safeInfo(fmt.Sprintf("launched pid=%d exited early but pid=%d is alive — not a crash", pid, other))
			return
		}
		safeWarn(fmt.Sprintf("client pid=%d died within 30s of launch", pid))
		bumpCrash()
		return
	}
	if atomic.LoadInt32(&healthTrusted) == 0 {
		atomic.StoreInt64(&launchPid, 0)
		return
	}
	var h clientHealth
	if readJSONFile(healthyFile, &h) && h.At >= at-5000 {
		atomic.StoreInt64(&launchPid, 0)
		atomic.StoreInt32(&zombieCount, 0)
		return
	}
	if elapsed > 3*time.Minute {
		atomic.StoreInt64(&launchPid, 0)
		n := atomic.AddInt32(&zombieCount, 1)
		safeWarn(fmt.Sprintf("client pid=%d alive but never reported healthy (%s) — count=%d", pid, elapsed.Round(time.Second), n))
		if n >= 2 {
			atomic.StoreInt32(&zombieCount, 0)
			repairClientInstall("client runs but never becomes healthy", "")
		}
	}
}

// ensureShortcut 给所有用户桌面（含公共桌面）摆正「陪玩管理」快捷方式。
// 客户端自己启动时也会重建一次，但它起不来的时候就没机会执行 ——
// 陪玩看到的就是「双击桌面图标没反应」。看门狗是系统权限，哪台机器都能修。
func ensureShortcut(exePath string, force bool) {
	if exePath == "" {
		return
	}
	if atomic.LoadInt32(&shortcutRepairDisabled) != 0 {
		// 单测里不碰桌面（见 shortcutRepairDisabled 的注释）。
		return
	}
	now := time.Now().UnixNano()
	if !force && now-atomic.LoadInt64(&lastShortcutMs) < 60*1e9 {
		return
	}
	atomic.StoreInt64(&lastShortcutMs, now)
	exe := strings.ReplaceAll(exePath, "'", "''")
	// 快捷方式名字跟着 exe 名走：陪玩端统一叫「蠢驴电竞」，客服电脑上是「客服管理」。
	// 以前陪玩端用 exe 名「陪玩管理」，客户端自己清理旧图标后，看门狗又把它建回来，
	// 桌面永远两个图标（老板 2026-10-28 再次报）。
	shortcutName := strings.TrimSuffix(filepath.Base(exePath), filepath.Ext(exePath))
	for _, n := range []string{"陪玩管理", "客服管理", "chunlv"} {
		if shortcutName == n {
			if n == "陪玩管理" || n == "chunlv" {
				shortcutName = "蠢驴电竞"
			}
			break
		}
	}
	name := strings.ReplaceAll(shortcutName, "'", "''")
	script := "$ErrorActionPreference='SilentlyContinue';" +
		"$exe='" + exe + "';" +
		"$dir=Split-Path -Parent $exe;" +
		"$name='" + name + "';" +
		"$pub=$env:PUBLIC; if(-not $pub){ $pub=[Environment]::GetEnvironmentVariable('PUBLIC','Machine') }; if(-not $pub){ $pub='C:\\Users\\Public' };" +
		"$desktops=@((Join-Path $pub 'Desktop'));" +
		"Get-ChildItem 'C:\\Users' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $d=Join-Path $_.FullName 'Desktop'; if(Test-Path -LiteralPath $d){ $desktops+=$d } };" +
		"$w=New-Object -ComObject WScript.Shell;" +
		"foreach($d in ($desktops | Select-Object -Unique)){" +
		" if(-not (Test-Path -LiteralPath $d)){ continue }" +
		" $lnk=Join-Path $d ($name+'.lnk');" +
		" $s=$w.CreateShortcut($lnk); $s.TargetPath=$exe; $s.WorkingDirectory=$dir; $s.IconLocation=($exe+',0'); $s.Description=$name; $s.Save();" +
		" Get-ChildItem -Path (Join-Path $d '*.lnk') -File -ErrorAction SilentlyContinue | ForEach-Object {" +
		"  if($_.Name -match $name){ return }" +
		"  if($_.Name -match '陪玩管理'){ Remove-Item -LiteralPath $_.FullName -Force; return }" +
		"  if(-not ($_.Name -match '蠢驴|chunlv|客服|陪玩')){ return }" +
		"  $t=$w.CreateShortcut($_.FullName).TargetPath;" +
		"  if(-not $t -or -not (Test-Path -LiteralPath $t) -or ($t -ine $exe)){ Remove-Item -LiteralPath $_.FullName -Force }" +
		" }" +
		"}"
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	if out, err := cmd.CombinedOutput(); err != nil {
		safeWarn(fmt.Sprintf("shortcut repair failed: %v %s", err, strings.TrimSpace(string(out))))
	} else {
		safeInfo("desktop shortcut repaired -> " + exePath)
	}
}

func hostName() string {
	h, err := os.Hostname()
	if err != nil {
		return "unknown"
	}
	return h
}

func fileSize(p string) int64 {
	if fi, err := os.Stat(p); err == nil {
		return fi.Size()
	}
	return -1
}

// isDirHoldingExe：命令行窗口 / 资源管理器这类「可能把某个目录当成当前目录按住」的进程。
// 目录改名被拒的现场，多看一眼这些进程就能对上是哪个窗口把目录按住了。
func isDirHoldingExe(name string) bool {
	for _, n := range []string{"cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "timeout.exe", "explorer.exe"} {
		if strings.EqualFold(name, n) {
			return true
		}
	}
	return false
}

// processSnapshot 列出会在更新时按住安装目录的常见进程（客户端本体 + 命令行窗口）。
func processSnapshot() string {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(snapshot)
	var b strings.Builder
	b.WriteString("[processes]\n")
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	n := 0
	for perr := windows.Process32First(snapshot, &pe); perr == nil; perr = windows.Process32Next(snapshot, &pe) {
		name := windows.UTF16PtrToString(&pe.ExeFile[0])
		if !isClientExe(name) && !isDirHoldingExe(name) {
			continue
		}
		fmt.Fprintf(&b, "  %s pid=%d\n", name, pe.ProcessID)
		n++
		if n >= 40 {
			break
		}
	}
	return b.String()
}

// serviceStateDiag 拼一段「这台机器现在到底什么状态」，回传云端备查。
func serviceStateDiag(extra string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "host=%s\n", hostName())
	// 同一台电脑换个网卡/换了身份就是另一条台账行，光看主机名分不清是谁（好几台克隆机同名）。
	fmt.Fprintf(&b, "machineId=%s\n", cachedMachineID)
	fmt.Fprintf(&b, "time=%s\n", time.Now().Format("2006-01-02 15:04:05"))
	fmt.Fprintf(&b, "watchdogBuild=%s (%s)\n", serviceBuild, serviceBuildNumber)
	fmt.Fprintf(&b, "healthTrusted=%v\n", atomic.LoadInt32(&healthTrusted) == 1)
	fmt.Fprintf(&b, "clientPath=%s\n", findClient())
	for _, d := range []string{`C:\Program Files\陪玩管理`, `C:\Program Files\@chunlvcompanion-electron`, `C:\Program Files\蠢驴电竞`, `C:\Program Files\客服管理`, `C:\Program Files\@chunlvcs-electron`} {
		if _, err := os.Stat(d); err != nil {
			continue
		}
		fmt.Fprintf(&b, "[dir] %s\n", d)
		entries, err := os.ReadDir(d)
		if err != nil {
			continue
		}
		for _, e := range entries {
			full := filepath.Join(d, e.Name())
			if e.IsDir() {
				fmt.Fprintf(&b, "  dir  %s\n", e.Name())
			} else {
				fmt.Fprintf(&b, "  file %s %d\n", e.Name(), fileSize(full))
			}
		}
	}
	for _, f := range []string{updateSignalFile, pendingUpdateFile, healthyFile, blockedFile} {
		if data, err := os.ReadFile(f); err == nil {
			fmt.Fprintf(&b, "[file] %s = %s\n", f, strings.TrimSpace(string(data)))
		}
	}
	if pc := preferredClientExe(); pc != "" {
		fmt.Fprintf(&b, "[file] %s = %s\n", preferredClientFile, pc)
	}
	b.WriteString(processSnapshot())
	if fi, err := os.Stat(filepath.Join(updateSignalDir, "update.zip")); err == nil {
		fmt.Fprintf(&b, "[file] update.zip = %d bytes\n", fi.Size())
	}
	if data, err := os.ReadFile(filepath.Join(logDir, "service.log")); err == nil {
		lines := strings.Split(strings.TrimRight(string(data), "\r\n"), "\n")
		if len(lines) > 40 {
			lines = lines[len(lines)-40:]
		}
		b.WriteString("[tail of service.log]\n")
		b.WriteString(strings.Join(lines, "\n"))
		b.WriteString("\n")
	}
	if extra != "" {
		b.WriteString("[extra]\n" + extra)
	}
	return b.String()
}

// reportDiag 把现场回传云端（最多 5 秒一次）。失败就算了，绝不因为它影响拉起客户端。
func reportDiag(source, text string) {
	now := time.Now().UnixNano()
	if now-atomic.LoadInt64(&lastDiagMs) < 5*1e9 {
		return
	}
	atomic.StoreInt64(&lastDiagMs, now)
	go func() {
		body, err := json.Marshal(map[string]string{
			"hostname": hostName(),
			"source":   source,
			"lines":    text,
		})
		if err != nil {
			return
		}
		req, err := http.NewRequest("POST", diagReportURL, bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-onboard-token", onboardToken)
		httpClient := &http.Client{Timeout: 30 * time.Second}
		resp, err := httpClient.Do(req)
		if err != nil {
			return
		}
		resp.Body.Close()
	}()
}

// repairClientInstall 兜底自愈：这份安装已经起不来了（exe 没了 / 刚拉起就死 /
// 一直不自报健康），就用本机留下的整包或云端整包重装一份。
// 走的还是原子换目录，不会再往坏目录上盖文件。
func repairClientInstall(why, preferDir string) string {
	now := time.Now().UnixNano()
	if now-atomic.LoadInt64(&repairLastTry) < 10*60*1e9 {
		return ""
	}
	atomic.StoreInt64(&repairLastTry, now)
	// 优先修「刚拉不起来的那个目录」：机器上可能同时存在好几分客户端目录
	// （蠢驴电竞 / @chunlvcompanion-electron / 陪玩管理），修错目录等于白折腾。
	dir := preferDir
	if dir == "" {
		if p := findClient(); p != "" {
			dir = filepath.Dir(p)
		} else {
			dir = findClientDir()
		}
	}
	if dir == "" {
		hint := preferDir
		if hint == "" {
			hint = clientPath
		}
		dir = defaultClientDir(hint)
	}
	// 先试本机留下的整包（省流量、断网也能自愈），不行再从云端重下一次。
	// 注意 localZipOrCloud 可能直接返回云端 URL —— 必须走 resolveZip 下载成文件，
	// 不能把 URL 当路径丢给解压（2026-09-23 实测报错：open zip: open http://...:
	// The filename, directory name, or volume label syntax is incorrect.，自愈等于没做）。
	cloudURL := cloudClientZipFor(dir)
	sources := []string{localZipOrCloud(dir)}
	if sources[0] != cloudURL {
		sources = append(sources, cloudURL)
	}
	for _, src := range sources {
		zip := src
		if strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") {
			p, err := resolveZip(src, "")
			if err != nil {
				safeErr(fmt.Sprintf("repair download failed (%s): %v", src, err))
				continue
			}
			zip = p
		}
		safeWarn(fmt.Sprintf("repairing client install (%s): dir=%s source=%s", why, dir, zip))
		reportDiag("repair", serviceStateDiag(fmt.Sprintf("why=%s\ndir=%s\nsource=%s", why, dir, zip)))
		killAllClientProcesses()
		time.Sleep(1500 * time.Millisecond)
		exe, err := applyUpdateAtomic(dir, zip, "")
		if err != nil {
			safeErr(fmt.Sprintf("repair failed (%s): %v", zip, err))
			continue
		}
		ensureShortcut(exe, true)
		safeInfo("repair done — " + exe)
		return findClient()
	}
	return ""
}

// findClientDir 找「目录还在、客户端却起不来」的残局目录（有 resources\app.asar 的我们的目录）。
func findClientDir() string {
	for _, base := range []string{`C:\Program Files`, `C:\Program Files (x86)`} {
		entries, err := os.ReadDir(base)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() || isSkippableDir(e.Name()) || !isClientDirName(e.Name()) {
				continue
			}
			dir := filepath.Join(base, e.Name())
			if _, err := os.Stat(filepath.Join(dir, "resources", "app.asar")); err != nil {
				continue
			}
			return dir
		}
	}
	return ""
}

// checkForUpdate 轮询更新信号文件，若存在就原子安装并重启客户端。
func checkForUpdate(installDir string) {
	data, err := os.ReadFile(updateSignalFile)
	if err != nil {
		return
	}
	var req updateRequest
	if json.Unmarshal(data, &req) != nil || req.URL == "" {
		return
	}
	// 信号按端隔离（2026-10-07）：一台机器上同时装了陪玩端和客服端时（客服机常见：
	// 以前装过陪玩端没删干净），update.json 是两端共用的 —— 以前不看产品，客服端写的
	// 信号会被这台（守陪玩端的）看门狗解压进陪玩端的安装目录，等于把陪玩端换成客服端。
	// 现在：信号里写明是哪一端、又不是我守的那一端，就直接不处理（这一端的东西一个字节都不动）。
	// 客户端侧也补了同一道判断（写信号之前先看本机看门狗守谁），两边各挡一道。
	if req.Kind != "" && req.Kind != myClientKind() {
		_ = os.Remove(updateSignalFile)
		safeWarn(fmt.Sprintf("ignoring update signal for %s (this watchdog watches %s)", req.Kind, myClientKind()))
		reportDiag("update-ignored-other-client", serviceStateDiag(fmt.Sprintf("signalKind=%s\nwatchKind=%s\nversion=%s", req.Kind, myClientKind(), req.Version)))
		return
	}
	// 老客户端写的信号里没有 kind，上面那关拦不到 —— 那就看「它已经下好、躺在本地的那份包」
	// 是给哪一端的。这一步刻意放在杀客户端之前：不对就直接不动这台机器，
	// 客户端一直在跑，接单/客服都不受影响。
	if req.LocalPath != "" {
		if fi, err := os.Stat(req.LocalPath); err == nil && fi.Size() > 10<<20 {
			if pk := zipProductKind(req.LocalPath); pk != "" && pk != myClientKind() {
				_ = os.Remove(updateSignalFile)
				safeWarn(fmt.Sprintf("refusing %s package for this %s machine (localPath=%s)", pk, myClientKind(), req.LocalPath))
				reportDiag("update-refused-wrong-product", serviceStateDiag(fmt.Sprintf("packageKind=%s\nlocalPath=%s\nversion=%s", pk, req.LocalPath, req.Version)))
				return
			}
		}
	}
	// 先把信号删掉：下面下载/解压要几分钟，期间别再被同一份信号触发第二遍。
	_ = os.Remove(updateSignalFile)
	if req.Version != "" && isVersionBlocked(req.Version) {
		safeWarn(fmt.Sprintf("ignoring update signal for blocked version %s", req.Version))
		reportDiag("update-blocked", serviceStateDiag(fmt.Sprintf("blockedVersion=%s", req.Version)))
		return
	}
	safeInfo(fmt.Sprintf("Update signal received (version=%s)", req.Version))
	// 解压到客户端「当前实际安装目录」（installDir 来自 findClient 返回的 clientPath）。
	// 不要写死「陪玩管理」目录：老机器可能装在「蠢驴电竞 / @chunlvcompanion-electron」，
	// 写死会把新版装到另一个目录，老目录那份坏客户端照样被 findClient 拉起来。
	destDir := installDir
	if destDir == "" {
		destDir = defaultClientDir(clientPath)
	}
	// 先验证整包（CRC）再杀客户端：坏缓存/下载损坏时把客户端继续留着，别反复杀掉重拉。
	zip, err := resolveZip(req.URL, req.LocalPath)
	if err != nil {
		safeErr(fmt.Sprintf("update download failed: %v — keeping the current install and running client", err))
		reportDiag("update-failed", serviceStateDiag(fmt.Sprintf("version=%s\nerror=%v", req.Version, err)))
		return
	}
	// 再挡一道：老客户端写的信号里没有 kind（上面那关拦不到），那就看整包内容 ——
	// 包里明确是另一端的 exe、而目标目录是这一端的，一样不装：宁可这一轮不更新，
	// 也不能把陪玩端换成客服端（换坏了这台机器就没人能接单了）。
	if pk := zipProductKind(zip); pk != "" && pk != kindOfClientPath(destDir) {
		safeErr(fmt.Sprintf("refusing %s package for %s install dir %s", pk, kindOfClientPath(destDir), destDir))
		reportDiag("update-refused-wrong-product", serviceStateDiag(fmt.Sprintf("packageKind=%s\ndestDir=%s\nversion=%s", pk, destDir, req.Version)))
		return
	}
	// 更新包已校验通过，才退出当前客户端并覆盖安装（保留原有退出后重拉流程）
	killAllClientProcesses()
	time.Sleep(2 * time.Second)
	exe, err := applyUpdateAtomic(destDir, zip, req.Version)
	if err != nil {
		// 安装目录还是更新前那一份，客户端照样拉得起来（顶多是旧版），机器不会变砖。
		safeErr(fmt.Sprintf("update failed: %v — keeping the current install", err))
		reportDiag("update-failed", serviceStateDiag(fmt.Sprintf("version=%s\nerror=%v", req.Version, err)))
		clientPID = 0
		clientPath = ""
		maybeLaunchClient()
		return
	}
	safeInfo(fmt.Sprintf("update to %s applied (%s)", req.Version, exe))
	selfUpdateIfNeeded(destDir)
	ensureShortcut(exe, true)
	maybeLaunchClient()
}

// isClientRunning checks if OUR launched PID is still alive. If we do not
// currently own a PID, it adopts any running client process so a manually
// started client is protected as well.
func isClientRunning() bool {
	if clientPID != 0 {
		h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, clientPID)
		if err != nil {
			// 句柄打不开 ≠ 进程没了：权限/瞬时错误（"The parameter is incorrect."）都会走到这里。
			// 拿进程快照再确认一次，只有真的查不到才算退出——否则会把活着的客户端当尸体，
			// 触发「杀掉正在跑的客户端再拉一个」（陪玩看到的就是闪退）。
			if processExists(clientPID) {
				safeWarn(fmt.Sprintf("PID %d still alive but OpenProcess failed: %v", clientPID, err))
				return true
			}
			safeWarn(fmt.Sprintf("PID %d gone: %v", clientPID, err))
			clientPID = 0
			return false
		}
		var exitCode uint32
		windows.GetExitCodeProcess(h, &exitCode)
		windows.CloseHandle(h)
		if exitCode != 259 { // STILL_ACTIVE
			safeWarn(fmt.Sprintf("PID %d exited code=%d", clientPID, exitCode))
			clientPID = 0
			return false
		}
		return true
	}

	if pid := findAnyClientPID(); pid != 0 {
		clientPID = pid
		safeInfo(fmt.Sprintf("Adopted running client pid=%d", pid))
		return true
	}
	return false
}

// processExists 用进程快照确认 PID 是否真的还在（OpenProcess 失败时的兜底判断）。
func processExists(pid uint32) bool {
	if pid == 0 {
		return false
	}
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return true // 拿不到快照时宁可当它还活着，别误杀
	}
	defer windows.CloseHandle(snapshot)

	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	err = windows.Process32First(snapshot, &pe)
	for err == nil {
		if pe.ProcessID == pid {
			return true
		}
		err = windows.Process32Next(snapshot, &pe)
	}
	return false
}

// findAnyClientPID returns the first running client process PID, or zero.
func findAnyClientPID() uint32 {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0
	}
	defer windows.CloseHandle(snapshot)

	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))

	var found uint32
	err = windows.Process32First(snapshot, &pe)
	for err == nil {
		name := windows.UTF16PtrToString(&pe.ExeFile[0])
		if isClientExe(name) {
			pid := pe.ProcessID
			if pid != 0 && pid != 4 && (found == 0 || pid < found) {
				found = uint32(pid)
			}
		}
		err = windows.Process32Next(snapshot, &pe)
	}
	return found
}

// setupExitEvent creates (or opens) the global named event that the client
// signals when an authorized exit was approved. It stays unsignaled until
// the client requests exit. The event DACL grants Everyone access so the
// non-elevated companion client can signal it from the user session.
func setupExitEvent() {
	sa := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{}))}
	if sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;WD)"); err == nil {
		sa.SecurityDescriptor = sd
	} else {
		safeWarn(fmt.Sprintf("SecurityDescriptorFromString failed: %v", err))
	}
	h, _ := windows.CreateEvent(&sa, 1, 0, windows.StringToUTF16Ptr(exitEventName))
	if h != 0 {
		exitEvent = h
		return
	}
	safeWarn("CreateEvent for authorized exit failed")
}

// consumeExitRequest returns true when the client has just requested an
// authorized exit. The event is reset so a single request triggers once.
func consumeExitRequest() bool {
	if exitEvent == 0 {
		return false
	}
	rc, err := windows.WaitForSingleObject(exitEvent, 0)
	if err != nil || rc != windows.WAIT_OBJECT_0 {
		return false
	}
	windows.ResetEvent(exitEvent)
	atomic.StoreInt32(&suppressLaunch, 1)
	return true
}

// WTS_SESSION_INFOW：枚举会话时拿到的每一条。
type wtsSessionInfo struct {
	SessionID      uint32
	WinStationName *uint16
	State          uint32
}

// WTSActive：这个会话有用户登录、正连着。
const wtsActive = 0

// pickActiveSessionID 从会话列表里挑一个「能拿到用户令牌的活动会话」。
// 单独抽出来是为了能在单测里喂假数据：真机上要跑 WTS 得是本机服务，测不了。
func pickActiveSessionID(infos []wtsSessionInfo, canQueryToken func(uint32) bool) (uint32, bool) {
	for i := range infos {
		if infos[i].State != wtsActive || infos[i].SessionID == 0 {
			continue
		}
		if canQueryToken(infos[i].SessionID) {
			return infos[i].SessionID, true
		}
	}
	return 0, false
}

// userSessionForLaunch 找一个「有登录用户」的会话号，去他的桌面上拉起客户端。
//
// 只用 WTSGetActiveConsoleSessionId 是不够的：那是**控制台**会话。机器锁着屏、或者
// 用户是从远程桌面登进来的（控制台那头没人），它就拿不到用户令牌，WTSQueryUserToken
// 直接失败 —— 老代码这时会退回「以 SYSTEM 在会话 0 里 exec 一份」。客户端是带界面的
// 程序，会话 0 里那份没人看得见、也用不上，Electron 的 GPU 子进程还会在那边
// 「崩溃 → 重启 → 再崩溃」转上几千次，白吃 CPU/内存。2026-10-15 在 192.168.1.6
// 抓到：一天 1.5MB / 8300 多条重启，任务管理器里同时挂着两个客户端进程；
// 192.168.1.4 也是同一个毛病。所以控制台令牌拿不到时，改成枚举会话挑一个活动的。
func userSessionForLaunch() (uint32, bool) {
	if sid, _, _ := procWTSGetActiveConsoleSessionId.Call(); sid != 0xFFFFFFFF {
		if canQueryUserToken(uint32(sid)) {
			return uint32(sid), true
		}
	}

	var (
		sessions *wtsSessionInfo
		count    uint32
	)
	// WTS_CURRENT_SERVER_HANDLE = 0；Version 必须是 1。
	if r, _, _ := procWTSEnumerateSessionsW.Call(
		0, 0, 1,
		uintptr(unsafe.Pointer(&sessions)),
		uintptr(unsafe.Pointer(&count)),
	); r == 0 {
		return 0, false
	}
	defer procWTSFreeMemory.Call(uintptr(unsafe.Pointer(sessions)))
	if sessions == nil || count == 0 {
		return 0, false
	}
	return pickActiveSessionID(unsafe.Slice(sessions, count), canQueryUserToken)
}

// canQueryUserToken 试拿一次这个会话的用户令牌（拿到就关掉），只用来判断会话能不能用。
func canQueryUserToken(sessionID uint32) bool {
	var token windows.Token
	if r, _, _ := procWTSQueryUserToken.Call(uintptr(sessionID), uintptr(unsafe.Pointer(&token))); r != 0 {
		token.Close()
		return true
	}
	return false
}

func launchInUserSession(exePath string) (uint32, error) {
	sessionID, ok := userSessionForLaunch()
	if !ok {
		return 0, fmt.Errorf("no logged-on user session")
	}

	var token windows.Token
	r1, _, _ := procWTSQueryUserToken.Call(uintptr(sessionID), uintptr(unsafe.Pointer(&token)))
	if r1 == 0 {
		return 0, fmt.Errorf("WTSQueryUserToken failed")
	}
	defer token.Close()

	// Impersonate the user to get their real environment
	advapi32 := windows.NewLazySystemDLL("advapi32.dll")
	procImpersonateLoggedOnUser := advapi32.NewProc("ImpersonateLoggedOnUser")
	procRevertToSelf := advapi32.NewProc("RevertToSelf")
	procImpersonateLoggedOnUser.Call(uintptr(token))
	var envBlock *uint16
	windows.CreateEnvironmentBlock(&envBlock, token, false)
	procRevertToSelf.Call()

	dir := filepath.Dir(exePath)
	exePtr, _ := syscall.UTF16PtrFromString(exePath)
	dirPtr, _ := syscall.UTF16PtrFromString(dir)

	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Desktop = windows.StringToUTF16Ptr(`winsta0\default`)
	si.ShowWindow = 1

	var pi windows.ProcessInformation

	flags := uint32(windows.NORMAL_PRIORITY_CLASS | windows.CREATE_UNICODE_ENVIRONMENT)

	err := windows.CreateProcessAsUser(
		token, exePtr, nil, nil, nil,
		false, flags,
		envBlock,
		dirPtr, &si, &pi,
	)

	if envBlock != nil {
		windows.DestroyEnvironmentBlock(envBlock)
	}

	if err != nil {
		return 0, err
	}

	pid := pi.ProcessId
	windows.CloseHandle(windows.Handle(pi.Process))
	windows.CloseHandle(windows.Handle(pi.Thread))
	return uint32(pid), nil
}

func launchClient() {
	if atomic.LoadInt32(&stopping) != 0 {
		return
	}

	now := time.Now().UnixNano()
	if now < atomic.LoadInt64(&launchBackoffUntil) {
		return
	}

	path := findClient()
	if path == "" {
		path = repairClientInstall("client exe not found", "")
	}
	if path == "" {
		safeWarn("Client exe not found")
		return
	}

	window := atomic.LoadInt64(&lastRestartWindow)
	if now-window > 10*60*1e9 {
		atomic.StoreInt32(&restartCount, 0)
		atomic.StoreInt64(&lastRestartWindow, now)
	}
	if atomic.AddInt32(&restartCount, 1) > 5 {
		atomic.StoreInt32(&restartCount, 0)
		atomic.StoreInt64(&lastRestartWindow, time.Now().UnixNano())
		safeWarn("Frequent relaunches detected — continuing without long backoff")
	}

	// Kill orphans from previous killed launches
	killAllClientProcesses()
	time.Sleep(1 * time.Second) // let file handles fully release
	if atomic.LoadInt32(&stopping) != 0 {
		return
	}

	safeInfo(fmt.Sprintf("Launching: %s", path))
	pid, err := launchInUserSession(path)
	if err != nil {
		// 拉不起来就这一轮先不拉，下一轮再试。**绝不退回「以 SYSTEM 在会话 0 里 exec 一份」**：
		// 客户端是带界面的程序，会话 0 里那份没人看得见、也没人用得上，Electron 的 GPU 子进程
		// 还会在那边「崩溃 → 重启」转上几千次，白吃 CPU/内存把整台机器拖卡 ——
		// 2026-10-15 在 192.168.1.6 抓到：一天 8300 多条重启，任务管理器里同时挂着两个
		// 陪玩管理.exe；192.168.1.4 也是同一份毛病。
		// 最常见的失败是「开机了但还没人登录」（服务启动比登录早），那会儿本来也没人要用客户端；
		// 等有人登录，下一轮自然会在他的桌面上把它拉起来。
		safeWarn(fmt.Sprintf("CreateProcessAsUser failed: %v — no user session to launch into, retry in 60s", err))
		atomic.StoreInt64(&launchBackoffUntil, time.Now().Add(60*time.Second).UnixNano())
		return
	} else {
		clientPID = pid
		safeInfo(fmt.Sprintf("Client started pid=%d", pid))
	}
	if clientPID == 0 {
		// 连进程都创建不出来：这份安装里的客户端已经不是个能跑的程序了
		// （解压到一半的 exe、被删了一半的目录都会这样）。光重试没有意义 ——
		// 日志里刷的 "Client PID gone — relaunching" 就是这么来的，
		// 陪玩那边看到的是「双击图标没反应」。这里直接整包重装一份。
		safeWarn("cannot start the client at all — repairing this install")
		repairClientInstall("client cannot be started", filepath.Dir(path))
		return
	}
	// 记住这次拉起的 PID 和时刻：接下来靠「它有没有活着 + 有没有自报健康」判断
	// 这份安装是不是坏的（进程在、界面却是死的，陪玩看到的就是「双击没反应」）。
	atomic.StoreInt64(&launchPid, int64(clientPID))
	atomic.StoreInt64(&launchAtMs, time.Now().UnixMilli())
	ensureShortcut(path, false)
}

// maybeLaunchClient starts a launch in the background so the service control
// loop is never blocked by kill/launch operations or crash-loop backoff.

var clientExitCh = make(chan uint32, 8)

// ensureExitWatcher 给当前客户端 PID 挂一个「进程退出即唤醒」的等待器。
//
// 这是从比心 LaunchDaemon 学来的做法：不用固定间隔轮询，而是用
// WaitForSingleObject 阻塞等客户端进程句柄——进程一退出，内核立刻唤醒，
// 主循环马上接管/重启，把恢复时间从「最多 5 秒」压到「毫秒级」。
// 每个 PID 只挂一个 watcher；watcher 自己退出时把 watchedPid 清回 0。
func ensureExitWatcher(pid uint32) {
	if pid == 0 {
		return
	}
	if atomic.LoadInt32(&watchedPid) == int32(pid) {
		return
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, pid)
	if err != nil {
		return
	}
	if !atomic.CompareAndSwapInt32(&watchedPid, 0, int32(pid)) {
		windows.CloseHandle(h)
		return
	}
	go func(pid uint32, h windows.Handle) {
		defer windows.CloseHandle(h)
		windows.WaitForSingleObject(h, windows.INFINITE)
		atomic.CompareAndSwapInt32(&watchedPid, int32(pid), 0)
		select {
		case clientExitCh <- pid:
		default:
		}
	}(pid, h)
}

func maybeLaunchClient() {
	if atomic.LoadInt32(&stopping) != 0 {
		return
	}
	if atomic.LoadInt32(&launchDisabled) != 0 {
		return
	}
	if !atomic.CompareAndSwapInt32(&launching, 0, 1) {
		return
	}

	go func() {
		defer atomic.StoreInt32(&launching, 0)
		if atomic.LoadInt32(&stopping) != 0 {
			return
		}
		launchClient()
	}()
}

type watchdogService struct{}

// ── 远程任务：以 SYSTEM 权限替客户端领任务并执行 ──────────────────────────────
//
// 为什么这件事交给看门狗，而不是客户端（老板 2026-10-01：「你看看还谁不是全自动的……
// 以后都弄全自动好么？」）：管理端下发的「一键诊断 / 远程指令 / 开通远程管理」都要管理员
// 权限，而客户端是以**登录用户**身份跑的 —— 2026-10-01 实拍：叶号那台（WIN-20260311RKT）
// 登录的 Windows 账号不是管理员，脚本第一行就报「是不是管理员: False」，任务白派。
// 看门狗是 SYSTEM 服务、开机就在跑，它来领任务就绕开了这个坑：没人登录、登录的是普通
// 账号，任务都照样能干。服务端也配合改成「看门狗来领过之后，客户端就领不到」。
const (
	machineReportURL = "http://1.117.229.36:3001/api/agent/machine-report"
	machineTasksURL  = "http://1.117.229.36:3001/api/agent/machine-tasks"
	machineResultURL = "http://1.117.229.36:3001/api/agent/machine-task-result"
	// 领任务的节奏：比客户端（60 秒）不慢，但开机先让自更新 / 拉起客户端忙完。
	// 2026-10-03：从 60 秒提到 20 秒 —— 实测「逐台开通远程管理」这条路走不通
	// （策略写了要重启才生效、C$ 可能没有、还有整段网段路由不到），
	// 看门狗任务通道成了唯一在全部机器上都通的控制面，60 秒一轮对操作来说太钝了。
	// 26 台 × 3 次/分钟 ≈ 78 次 GET/分钟，对 Nest+PG 可以忽略。
	remoteTickEvery = 20 * time.Second
	remoteFirstTick = 90 * time.Second
	// 一条任务最多让脚本跑多久（服务端下发的 timeoutSec 也在这个上限内）。
	remoteTaskMaxSec = 600
	// 传文件任务的单文件上限（日志/截图够用，避免一条任务把磁盘撑爆）。
	remoteFileMaxBytes = 64 << 20
)

var (
	lastRemoteTick    int64
	remoteTaskBusy    int32
	cachedMachineID   string
	cachedMachineIDAt int64
)

// remoteTask 是服务端下发的任务（字段名跟 apps/server 的 buildTaskPayload 一一对应）。
//
// 2026-10-03 扩了四种**通用原语**（不是给某个功能写死逻辑）：
//
//	urlscript —— 服务端给 URL + sha256，看门狗下载校验后当脚本跑（绕开 4000 字符上限、
//	             也不用再往公网 /uploads 丢脚本）
//	fetch     —— URL → 本机指定路径（给机器送文件：修复脚本、配置、看门狗本体都行）
//	send      —— 本机指定路径 → 服务端 uploadUrl（从机器取文件：日志、报告、截图，
//	             不用再依赖 C$ 管理共享）
//	usersession —— 在**登录用户会话**里执行（有些事 SYSTEM 会话干不了：截屏、UI 操作、
//	             拉起用户态程序），输出重定向到文件后回传
//
// 有了这四个，远程控制脚本（probe / fix-watchdog / 就绪性自检 / 传文件）就不需要
// 目标机开 C$、开 RPC、开 WinRM、装第三方远控 —— 也就是不再需要「每台单独配置」。
type remoteTask struct {
	ID         string   `json:"id"`
	Type       string   `json:"type"`
	Mode       string   `json:"mode"`
	Script     string   `json:"script"`
	ScriptURL  string   `json:"scriptUrl"`
	SHA256     string   `json:"sha256"`
	URL        string   `json:"url"`
	LocalPath  string   `json:"localPath"`
	UploadURL  string   `json:"uploadUrl"`
	FileName   string   `json:"fileName"`
	Backup     bool     `json:"backup"`
	Args       []string `json:"args"`
	Command    string   `json:"command"`
	TimeoutSec int      `json:"timeoutSec"`
	Reason     string   `json:"reason"`
}

// isVirtualAdapter：跟客户端 machine-agent.js 用同一套判断，两边算出来的机器编号才一致。
func isVirtualAdapter(name string) bool {
	l := strings.ToLower(name)
	for _, k := range []string{"virtual", "vmware", "vmnet", "hyper-v", "loopback", "docker", "vethernet"} {
		if strings.Contains(l, k) {
			return true
		}
	}
	return false
}

// networkFingerprint：本机真实网卡的 IP 列表 / MAC / 主 IP（跳过虚拟网卡、回环、169.254）。
func networkFingerprint() ([]string, string, string) {
	ips := []string{}
	mac := ""
	primary := ""
	ifaces, err := net.Interfaces()
	if err != nil {
		return ips, mac, primary
	}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		if isVirtualAdapter(ifc.Name) {
			continue
		}
		addrs, aerr := ifc.Addrs()
		if aerr != nil {
			continue
		}
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			v4 := ipnet.IP.To4()
			if v4 == nil {
				continue
			}
			ip := v4.String()
			if ip == "127.0.0.1" || strings.HasPrefix(ip, "169.254.") {
				continue
			}
			ips = append(ips, ip)
			if mac == "" && len(ifc.HardwareAddr) >= 6 {
				mac = strings.ToUpper(strings.ReplaceAll(ifc.HardwareAddr.String(), ":", "-"))
			}
			if primary == "" && strings.HasPrefix(ip, "192.168.") {
				primary = ip
			}
		}
	}
	if primary == "" && len(ips) > 0 {
		primary = ips[0]
	}
	return ips, mac, primary
}

// localMachineID：计算机名 + 网卡 MAC（算法跟客户端一致）。这只是「报上去」用的一个初值，
// 真正的台账号以服务端认下来的为准（脚本行会被归并到客户端台账那一行）。
func localMachineID() string {
	keep := func(r rune, dash bool) rune {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			return r
		}
		if dash && r == '-' {
			return r
		}
		return -1
	}
	base := strings.Map(func(r rune) rune { return keep(r, true) }, strings.ToLower(hostName()))
	_, mac, _ := networkFingerprint()
	macPart := strings.Map(func(r rune) rune { return keep(r, false) }, strings.ToLower(mac))
	if macPart != "" {
		return base + "-" + macPart
	}
	return base
}

// watchdogReportBody：看门狗上报自己时带的那份信息。
// 故意不带 appVersion —— 服务端对「脚本来源」的上报会保留客户端报的版本，
// 看门狗跟着混一个进去就会把客户端版本号写坏。
func watchdogReportBody() map[string]any {
	ips, mac, primary := networkFingerprint()
	kind := readClientKind()
	clientType := "COMPANION"
	if kind == clientKindCs {
		clientType = "CS"
	}
	return map[string]any{
		"machineId":     localMachineID(),
		"clientType":    clientType,
		"hostname":      hostName(),
		"ips":           ips,
		"primaryIp":     primary,
		"mac":           mac,
		"os":            strings.TrimSpace(os.Getenv("OS")),
		"watchdogBuild": serviceBuildNumber,
		"systemPoller":  true,
		"source":        "watchdog",
	}
}

func postJSON(url string, payload any) (map[string]any, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest("POST", url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-onboard-token", onboardToken)
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func serverBaseURL() string {
	return strings.TrimSuffix(machineReportURL, "/api/agent/machine-report")
}

// machineIDForServer：上报自己、拿回服务端认下来的台账号。
//
// 每次领任务前都报一次（60 秒一次，跟客户端一个节奏）：这次上报同时就是「看门狗还活着」
// 的凭证 —— 服务端靠它把管理端下发的任务从「客户端（登录用户权限）」转给「看门狗（SYSTEM）」
// 执行（见 machine.service.ts 的 systemPollerAlive）。
func machineIDForServer() string {
	now := time.Now().UnixNano()
	out, err := postJSON(machineReportURL, watchdogReportBody())
	if err != nil {
		safeWarn("看门狗上报失败: " + err.Error())
		// 服务端偶尔连不上（重启 / 断网）时，用半小时内认下来的台账号继续领任务。
		if cachedMachineID != "" && now-cachedMachineIDAt < int64(30*time.Minute) {
			return cachedMachineID
		}
		return ""
	}
	id := ""
	if data, ok := out["data"].(map[string]any); ok {
		id, _ = data["machineId"].(string)
	}
	if id == "" {
		return ""
	}
	cachedMachineID = id
	cachedMachineIDAt = now
	return id
}

func fetchRemoteTasks(machineID string) []remoteTask {
	req, err := http.NewRequest("GET", machineTasksURL+"?machineId="+machineID+"&limit=3&as=system", nil)
	if err != nil {
		return nil
	}
	req.Header.Set("x-onboard-token", onboardToken)
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	var out struct {
		Data struct {
			Tasks []remoteTask `json:"tasks"`
		} `json:"data"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil
	}
	return out.Data.Tasks
}

// runHiddenTimeout：跟 runHidden 一样不弹窗，但带超时 —— 诊断脚本卡住时不能把看门狗一起拖住。
func runHiddenTimeout(timeout time.Duration, args ...string) (string, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell.exe", args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	// 不能用 CombinedOutput：孙进程会把管道句柄一起继承走，超时只杀得掉 powershell.exe，
	// 管道永远不关、Wait 永远不返回 —— 2026-10-03 真机实测，一条挂住的远程任务
	// （cmd.exe 里跑 sc.exe）就把整台机器的看门狗卡死：remoteTaskBusy 永不复位，
	// 之后连上报都不做了。改成写内存缓冲 + WaitDelay：子进程一退出就返回，超时也一定返回。
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	cmd.WaitDelay = 10 * time.Second
	err := cmd.Run()
	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	}
	text := strings.TrimSpace(out.String())
	if ctx.Err() == context.DeadlineExceeded {
		return text, code, fmt.Errorf("执行超时（%s）已被中断", timeout)
	}
	return text, code, err
}

func trimBOM(s string) string {
	return strings.TrimPrefix(s, "\uFEFF")
}

// runRemoteTask：跑一条任务，把输出回传服务端。跟客户端 machine-agent 的行为一致。
// runRemoteTask：跑一条任务，把输出回传服务端。跟客户端 machine-agent 的行为一致。
func runRemoteTask(machineID string, t remoteTask) {
	started := time.Now()
	timeout := time.Duration(t.TimeoutSec) * time.Second
	if timeout <= 0 || timeout > remoteTaskMaxSec*time.Second {
		timeout = 240 * time.Second
	}

	lines, code, err := executeRemoteTask(t, timeout)

	status := "ok"
	errText := ""
	if err != nil || code != 0 {
		status = "failed"
		if err != nil {
			errText = err.Error()
		} else {
			errText = fmt.Sprintf("exit=%d", code)
		}
	}
	if len(lines) > 380000 {
		lines = lines[:380000]
	}
	if _, perr := postJSON(machineResultURL, map[string]any{
		"taskId":    t.ID,
		"machineId": machineID,
		"hostname":  hostName(),
		"status":    status,
		"exitCode":  code,
		"lines":     lines,
		"error":     errText,
		"tookMs":    time.Since(started).Milliseconds(),
	}); perr != nil {
		safeWarn("远程任务回执失败: " + perr.Error())
	}
	safeInfo(fmt.Sprintf("远程任务执行完 %s/%s [%s] exit=%d", t.Type, t.Mode, status, code))
}

// executeRemoteTask 按 mode 分发。四种新原语见 remoteTask 的注释。
func executeRemoteTask(t remoteTask, timeout time.Duration) (string, int, error) {
	switch strings.ToLower(strings.TrimSpace(t.Mode)) {
	case "command":
		return runHiddenTimeout(timeout, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", t.Command)
	case "urlscript":
		return runScriptMode(t, timeout, t.ScriptURL)
	case "fetch":
		return runFetchMode(t)
	case "send":
		return runSendMode(t)
	case "usersession":
		return runUserSessionMode(t, timeout)
	default:
		return runScriptMode(t, timeout, "")
	}
}

// taskFilePaths：一条任务用到的脚本/输出路径（按任务 id 前 8 位区分）。
func taskFilePaths(id string) (dir, scriptFile, outFile string, err error) {
	dir = filepath.Join(updateSignalDir, "tasks")
	if mkErr := os.MkdirAll(dir, 0755); mkErr != nil {
		return "", "", "", mkErr
	}
	tag := id
	if len(tag) > 8 {
		tag = tag[:8]
	}
	if tag == "" {
		tag = fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return dir, filepath.Join(dir, "task-"+tag+".ps1"), filepath.Join(dir, "task-"+tag+".log"), nil
}

// runScriptMode：跑 PowerShell 脚本。scriptURL 非空 = 先下载校验再跑（urlscript），
// 否则跑服务端内联过来的 t.Script（老行为，保持不变）。
func runScriptMode(t remoteTask, timeout time.Duration, scriptURL string) (string, int, error) {
	dir, scriptFile, outFile, err := taskFilePaths(t.ID)
	if err != nil {
		return "", 1, fmt.Errorf("远程任务目录建不起来: %w", err)
	}
	_ = dir
	_ = os.Remove(outFile)

	if scriptURL != "" {
		if _, err := downloadAnyFile(scriptURL, scriptFile); err != nil {
			return "", 1, fmt.Errorf("脚本下载失败: %w", err)
		}
		if err := verifySHA256File(scriptFile, t.SHA256); err != nil {
			_ = os.Remove(scriptFile)
			return "", 1, err
		}
		if err := ensureUTF8BOM(scriptFile); err != nil {
			return "", 1, fmt.Errorf("脚本补 BOM 失败: %w", err)
		}
	} else {
		// PS 5.1 不认没 BOM 的 UTF-8，中文会变乱码 —— 服务端那段脚本里全是中文。
		// 服务端现在自己也会带 BOM，所以先 trim 掉再补，免得出现两个 BOM。
		payload := append([]byte{0xEF, 0xBB, 0xBF}, []byte(trimBOM(t.Script))...)
		if wErr := os.WriteFile(scriptFile, payload, 0644); wErr != nil {
			return "", 1, fmt.Errorf("远程任务脚本写不下去: %w", wErr)
		}
	}

	args := []string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile}
	for _, a := range t.Args {
		a = strings.ReplaceAll(a, "__OUT__", outFile)
		a = strings.ReplaceAll(a, "__SERVER__", serverBaseURL())
		args = append(args, a)
	}
	stdout, code, runErr := runHiddenTimeout(timeout, args...)
	lines := ""
	if data, rErr := os.ReadFile(outFile); rErr == nil {
		lines = trimBOM(string(data))
	}
	if strings.TrimSpace(lines) == "" {
		lines = "[看门狗] 脚本没有生成报告文件，退回命令输出：\n" + stdout
	}
	if runErr != nil {
		return lines, code, runErr
	}
	return lines, code, nil
}

// runFetchMode：URL → 本机指定路径。给机器送文件用（修复脚本、配置、甚至看门狗本体）。
//
// 顺序很重要：先下到 .part → 校验 sha256 → 备份原文件 → 原子替换。
// 2026-10-03 第一版是先写目标路径再校验，sha 不匹配时会在目标机上留一个坏文件
// （单测 TestFetchModeWritesFileAndRejectsBadSHA 就是钉这条）。
func runFetchMode(t remoteTask) (string, int, error) {
	if strings.TrimSpace(t.URL) == "" || strings.TrimSpace(t.LocalPath) == "" {
		return "", 1, fmt.Errorf("fetch 任务缺少 url 或 localPath")
	}
	dest := expandTaskPath(t.LocalPath)
	tmp := dest + ".dl"
	_ = os.Remove(tmp)
	if _, err := downloadAnyFile(t.URL, tmp); err != nil {
		return "", 1, fmt.Errorf("下载失败: %w", err)
	}
	if err := verifySHA256File(tmp, t.SHA256); err != nil {
		_ = os.Remove(tmp)
		return "", 1, err
	}
	sha, _ := sha256HexOf(tmp)
	backup := ""
	if t.Backup && fileSize(dest) > 0 {
		backup = dest + ".bak-" + time.Now().Format("20060102-150405")
		if err := copyFile(dest, backup); err != nil {
			_ = os.Remove(tmp)
			return "", 1, fmt.Errorf("备份原文件失败: %w", err)
		}
	}
	if err := os.Rename(tmp, dest); err != nil {
		_ = os.Remove(tmp)
		return "", 1, fmt.Errorf("替换 %s 失败: %w", dest, err)
	}
	return fmt.Sprintf("OK 已写入 %s\nsize=%d\nsha256=%s\nbackup=%s", dest, fileSize(dest), sha, backup), 0, nil
}

// runSendMode：本机指定路径 → 服务端 uploadUrl。从机器取文件用（日志、报告、截图），
// 这样就不用再依赖 C$ 管理共享了。
func runSendMode(t remoteTask) (string, int, error) {
	if strings.TrimSpace(t.UploadURL) == "" {
		return "", 1, fmt.Errorf("send 任务缺少 uploadUrl")
	}
	src := expandTaskPath(t.LocalPath)
	if src == "" {
		return "", 1, fmt.Errorf("send 任务缺少 localPath")
	}
	if fileSize(src) <= 0 {
		return "", 1, fmt.Errorf("要上传的文件不存在或为空: %s", src)
	}
	if fileSize(src) > remoteFileMaxBytes {
		return "", 1, fmt.Errorf("文件 %d 字节超过上限 %d", fileSize(src), remoteFileMaxBytes)
	}
	sha, _ := sha256HexOf(src)
	name := t.FileName
	if name == "" {
		name = filepath.Base(src)
	}
	resp, err := uploadFileTo(t.UploadURL, src, name)
	if err != nil {
		return "", 1, fmt.Errorf("上传失败: %w", err)
	}
	return fmt.Sprintf("OK 已上传 %s (%d 字节)\nsha256=%s\n服务端回执: %s", src, fileSize(src), sha, resp), 0, nil
}

// runUserSessionMode：在**登录用户会话**里执行命令（截屏、UI 操作、用户态程序）。
// 输出靠重定向到文件再读回：跨会话拿不到子进程的管道。
func runUserSessionMode(t remoteTask, timeout time.Duration) (string, int, error) {
	if strings.TrimSpace(t.Command) == "" {
		return "", 1, fmt.Errorf("usersession 任务缺少 command")
	}
	dir, _, _, err := taskFilePaths(t.ID)
	if err != nil {
		return "", 1, fmt.Errorf("远程任务目录建不起来: %w", err)
	}
	tag := t.ID
	if len(tag) > 8 {
		tag = tag[:8]
	}
	if tag == "" {
		tag = fmt.Sprintf("%d", time.Now().UnixNano())
	}
	outFile := filepath.Join(dir, "user-"+tag+".log")
	_ = os.Remove(outFile)

	cmdLine := buildUserSessionCommand(t.Command, outFile)
	pid, err := launchCommandInUserSession(cmdLine)
	if err != nil {
		return "", 1, fmt.Errorf("用户会话里起进程失败: %w", err)
	}

	deadline := time.Now().Add(timeout)
	var lastSize int64
	stable := 0
	for time.Now().Before(deadline) {
		time.Sleep(2 * time.Second)
		sz := fileSize(outFile)
		if sz > 0 && sz == lastSize {
			stable++
			if stable >= 2 {
				break
			}
		} else {
			stable = 0
		}
		lastSize = sz
	}
	data, rErr := os.ReadFile(outFile)
	if rErr != nil {
		return fmt.Sprintf("已在用户会话执行 pid=%d，但没有拿到输出文件（命令可能还在跑）：%s", pid, cmdLine), 0, nil
	}
	return fmt.Sprintf("pid=%d\n%s", pid, trimBOM(string(data))), 0, nil
}

// buildUserSessionCommand：把命令包成「执行 + 输出落盘」的一行，便于跨会话取回结果。
func buildUserSessionCommand(command, outFile string) string {
	return fmt.Sprintf(`cmd.exe /c "%s > "%s" 2>&1"`, command, outFile)
}

// launchCommandInUserSession：跟 launchInUserSession 同一套（WTS 拿用户令牌 + CreateProcessAsUser），
// 但接受**任意命令行**，并且隐藏窗口。用于 usersession 任务。
func launchCommandInUserSession(cmdLine string) (uint32, error) {
	sessionID, _, _ := procWTSGetActiveConsoleSessionId.Call()
	if sessionID == 0xFFFFFFFF {
		return 0, fmt.Errorf("当前没有活动的控制台会话（没人登录）")
	}
	var token windows.Token
	if r1, _, _ := procWTSQueryUserToken.Call(sessionID, uintptr(unsafe.Pointer(&token))); r1 == 0 {
		return 0, fmt.Errorf("WTSQueryUserToken 失败")
	}
	defer token.Close()

	advapi32 := windows.NewLazySystemDLL("advapi32.dll")
	procImpersonateLoggedOnUser := advapi32.NewProc("ImpersonateLoggedOnUser")
	procRevertToSelf := advapi32.NewProc("RevertToSelf")
	procImpersonateLoggedOnUser.Call(uintptr(token))
	var envBlock *uint16
	windows.CreateEnvironmentBlock(&envBlock, token, false)
	procRevertToSelf.Call()
	defer func() {
		if envBlock != nil {
			windows.DestroyEnvironmentBlock(envBlock)
		}
	}()

	cmdPtr, _ := syscall.UTF16PtrFromString(cmdLine)
	dirPtr, _ := syscall.UTF16PtrFromString(`C:\Windows\System32`)
	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Desktop = windows.StringToUTF16Ptr(`winsta0\default`)
	si.ShowWindow = 0
	var pi windows.ProcessInformation
	const createNoWindow = 0x08000000
	flags := uint32(windows.NORMAL_PRIORITY_CLASS | windows.CREATE_UNICODE_ENVIRONMENT | createNoWindow)
	if err := windows.CreateProcessAsUser(token, nil, cmdPtr, nil, nil, false, flags, envBlock, dirPtr, &si, &pi); err != nil {
		return 0, err
	}
	windows.CloseHandle(windows.Handle(pi.Process))
	windows.CloseHandle(windows.Handle(pi.Thread))
	return uint32(pi.ProcessId), nil
}

// expandTaskPath：任务里的路径统一用系统变量占位，避免服务端写死 C:\ProgramData 之类。
// 同时支持 Windows 习惯的 %TEMP% 和 os.ExpandEnv 的 $VAR —— 2026-10-03 单测发现
// 只用 os.ExpandEnv 的话 %TEMP% 原样保留（os.ExpandEnv 不认百分号语法）。
func expandTaskPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	p = taskPathEnvRe.ReplaceAllStringFunc(p, func(m string) string {
		name := m[1 : len(m)-1]
		if v := os.Getenv(name); v != "" {
			return v
		}
		return m
	})
	return os.ExpandEnv(p)
}

var taskPathEnvRe = regexp.MustCompile(`%([A-Za-z_][A-Za-z0-9_()]*)%`)

// ensureUTF8BOM：PS 5.1 读没 BOM 的 UTF-8 会按 GBK 解，中文脚本会直接解析失败。
func ensureUTF8BOM(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}) {
		return nil
	}
	return os.WriteFile(path, append([]byte{0xEF, 0xBB, 0xBF}, data...), 0644)
}

// downloadAnyFile：下载任意文件（不要求 PE 头 —— downloadFileTo 那条路只给 exe 用）。
func downloadAnyFile(url, dest string) (int64, error) {
	resp, err := http.Get(url)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return 0, fmt.Errorf("下载状态码 %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0755); err != nil {
		return 0, err
	}
	tmp := dest + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return 0, err
	}
	n, cerr := io.Copy(f, io.LimitReader(resp.Body, remoteFileMaxBytes+1))
	serr := f.Sync()
	f.Close()
	if cerr != nil {
		_ = os.Remove(tmp)
		return 0, cerr
	}
	if serr != nil {
		_ = os.Remove(tmp)
		return 0, serr
	}
	if resp.ContentLength > 0 && n != resp.ContentLength {
		_ = os.Remove(tmp)
		return 0, fmt.Errorf("下载不完整: 收到 %d / 应为 %d 字节", n, resp.ContentLength)
	}
	if n > remoteFileMaxBytes {
		_ = os.Remove(tmp)
		return 0, fmt.Errorf("文件超过上限 %d 字节", remoteFileMaxBytes)
	}
	if n == 0 {
		_ = os.Remove(tmp)
		return 0, fmt.Errorf("下载到 0 字节")
	}
	return n, os.Rename(tmp, dest)
}

// verifySHA256File：服务端给了 sha256 就必须一对一对上（防止中间被换掉/下到半截）。
func verifySHA256File(path, want string) error {
	want = strings.ToLower(strings.TrimSpace(want))
	if want == "" {
		return nil
	}
	got, err := sha256HexOf(path)
	if err != nil {
		return err
	}
	if got != want {
		return fmt.Errorf("sha256 不匹配: 期望 %s 实际 %s", want, got)
	}
	return nil
}

func sha256HexOf(path string) (string, error) {
	sum, err := fileSHA256(path)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sum), nil
}

// uploadFileTo：把本机文件 POST 给服务端（原始字节流 + 共享令牌），返回服务端回执正文。
func uploadFileTo(uploadURL, localPath, fileName string) (string, error) {
	f, err := os.Open(localPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	req, err := http.NewRequest("POST", uploadURL, f)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("x-onboard-token", onboardToken)
	req.Header.Set("x-chunlv-filename", fileName)
	if st, serr := f.Stat(); serr == nil {
		req.ContentLength = st.Size()
	}
	resp, err := (&http.Client{Timeout: 10 * time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode != 200 && resp.StatusCode != 201 {
		return "", fmt.Errorf("服务端返回 %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return strings.TrimSpace(string(body)), nil
}

// remoteTaskTick：5 秒一轮的主循环叫它，内部限流到 60 秒一次，且同一时刻只跑一轮。
func remoteTaskTick() {
	now := time.Now().UnixNano()
	if now-atomic.LoadInt64(&lastRemoteTick) < int64(remoteTickEvery) {
		return
	}
	atomic.StoreInt64(&lastRemoteTick, now)
	if !atomic.CompareAndSwapInt32(&remoteTaskBusy, 0, 1) {
		return
	}
	go func() {
		defer atomic.StoreInt32(&remoteTaskBusy, 0)
		id := machineIDForServer()
		if id == "" {
			return
		}
		for _, t := range fetchRemoteTasks(id) {
			safeInfo("以系统权限领到远程任务 " + t.Type + " " + t.ID)
			runRemoteTask(id, t)
		}
	}()
}

func (s *watchdogService) Execute(args []string, r <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	const cmdsAccepted = svc.AcceptStop | svc.AcceptShutdown
	atomic.StoreInt32(&stopping, 0)

	status <- svc.Status{State: svc.StartPending}
	safeInfo(fmt.Sprintf("SystemHelper service starting (build %s / %s)", serviceBuild, serviceBuildNumber))
	if parseBuildNumber([]byte(buildTagLiteral)) != serviceBuildNumber {
		safeWarn("build marker mismatch — self-update disabled until fixed")
	}

	if p := findClient(); p != "" {
		safeInfo(fmt.Sprintf("Client found at %s", p))
		selfUpdateIfNeeded(filepath.Dir(p))
	} else {
		safeWarn("Client not found")
	}

	status <- svc.Status{State: svc.Running, Accepts: cmdsAccepted}
	setupExitEvent()
	ensureUpdateDir()
	cleanupStaleDirs()
	cleanupSelfUpdateLeftovers()
	reportDiag("service-start", serviceStateDiag(""))

	// On startup: if client is missing, launch it
	if !isClientRunning() {
		maybeLaunchClient()
	}

	// 第一次问云端：开机三分钟后再来，别跟开机那一阵抢。
	atomic.StoreInt64(&lastCloudCheck, time.Now().Add(-cloudCheckInterval+cloudFirstCheckDelay).UnixNano())
	// 第一次领远程任务：开机 90 秒后再来（同样别跟开机那一阵、跟自更新抢）。
	atomic.StoreInt64(&lastRemoteTick, time.Now().Add(-remoteTickEvery+remoteFirstTick).UnixNano())

	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			if atomic.LoadInt32(&stopping) != 0 {
				continue
			}
			writeHeartbeat()
			if consumeExitRequest() {
				safeInfo("Authorized exit requested — suppressing auto-relaunch until reboot")
				continue
			}
			if atomic.LoadInt32(&suppressLaunch) != 0 {
				// A different client PID means the user manually started the app again.
				if pid := findAnyClientPID(); pid != 0 && pid != clientPID {
					clientPID = pid
					atomic.StoreInt32(&suppressLaunch, 0)
					safeInfo(fmt.Sprintf("Manual client start detected pid=%d — resuming watchdog", pid))
				}
				continue
			}
			if p := findClient(); p != "" {
				checkForUpdate(filepath.Dir(p))
			}
			checkUpdateHealth()
			checkLaunchOutcome()
			cloudSelfUpdateCheck()
			// 管理端下发的远程任务：以 SYSTEM 权限跑（客户端登录的是普通账号也能干）。
			remoteTaskTick()
			if !isClientRunning() {
				// 「我这个 PID 没了」不等于「机器上没有客户端」。
				// 开机时服务的启动和客户端自己的登录项会同时拉起客户端，抢不到单实例锁的那个进程
				// 会立刻退出（exit code 0 / PID 查不到）；老逻辑这时直接 kill + 重启，
				// 把「正常运行的那个客户端」一起杀掉，陪玩看到的就是「客户端突然闪退」。
				// 现在先看机器上还有没有活着的客户端：有就接管它，没有才拉起。
				if pid := findAnyClientPID(); pid != 0 {
					clientPID = pid
					safeInfo(fmt.Sprintf("Tracked PID gone but a live client exists pid=%d — adopting it instead of relaunching", pid))
				} else {
					safeWarn("Client PID gone — relaunching")
					maybeLaunchClient()
				}
			}

			if atomic.LoadInt32(&suppressLaunch) == 0 {
				ensureExitWatcher(clientPID)
			}

		case pid := <-clientExitCh:
			if atomic.LoadInt32(&stopping) != 0 {
				continue
			}
			safeWarn(fmt.Sprintf("Exit watcher fired for client pid %d — immediate supervision", pid))
			if !isClientRunning() {
				if p := findAnyClientPID(); p != 0 {
					clientPID = p
					safeInfo(fmt.Sprintf("Adopted live client pid=%d after watcher event", p))
				} else {
					maybeLaunchClient()
				}
			} else {
				ensureExitWatcher(clientPID)
			}

		case c := <-r:
			switch c.Cmd {
			case svc.Interrogate:
				status <- c.CurrentStatus
			case svc.Stop, svc.Shutdown:
				atomic.StoreInt32(&stopping, 1)
				safeInfo("Service stopping")
				status <- svc.Status{State: svc.StopPending}
				return false, 0
			default:
			}
		}
	}
}

func usage() {
	fmt.Fprintf(os.Stderr, "Usage: %s [install|remove|run]\n", os.Args[0])
	os.Exit(2)
}

func main() {
	if len(os.Args) >= 2 {
		switch strings.ToLower(os.Args[1]) {
		case "install":
			if err := installService(); err != nil {
				log.Fatalf("Install failed: %v", err)
			}
			fmt.Println("SystemHelper service installed successfully.")
			return
		case "remove":
			if err := removeService(); err != nil {
				log.Fatalf("Remove failed: %v", err)
			}
			fmt.Println("SystemHelper service removed successfully.")
			return
		case "run":
			runForeground()
			return
		default:
			usage()
		}
	}

	var err error
	elog, err = eventlog.Open(serviceName)
	if err != nil {
		log.Printf("Warning: eventlog unavailable: %v", err)
	}

	safeInfo(fmt.Sprintf("%s service starting", serviceName))

	err = svc.Run(serviceName, &watchdogService{})
	if err != nil {
		safeErr(fmt.Sprintf("Service failed: %v", err))
		return
	}

	safeInfo("Service stopped")
}

func installService() error {
	// 先记下「这台电脑的看门狗该守谁」：陪玩端 install --client=companion，
	// 客服端 install --client=cs。不认参数时保持老行为（守陪玩端）。
	writeClientKindFromArgs()
	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("cannot get exe path: %w", err)
	}

	mgr, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_ALL_ACCESS)
	if err != nil {
		return fmt.Errorf("OpenSCManager failed (need admin): %w", err)
	}
	defer windows.CloseServiceHandle(mgr)

	svcHandle, err := windows.CreateService(
		mgr,
		windows.StringToUTF16Ptr(serviceName),
		windows.StringToUTF16Ptr("System Helper Service"),
		windows.SERVICE_ALL_ACCESS,
		windows.SERVICE_WIN32_OWN_PROCESS,
		windows.SERVICE_AUTO_START,
		windows.SERVICE_ERROR_NORMAL,
		windows.StringToUTF16Ptr(exePath),
		nil, nil, nil, nil, nil,
	)
	if err != nil {
		return fmt.Errorf("CreateService failed: %w", err)
	}
	defer windows.CloseServiceHandle(svcHandle)

	actions := []windows.SC_ACTION{
		{Type: windows.SC_ACTION_RESTART, Delay: 30000},
		{Type: windows.SC_ACTION_RESTART, Delay: 60000},
		{Type: windows.SC_ACTION_NONE, Delay: 0},
	}
	windows.ChangeServiceConfig2(svcHandle, windows.SERVICE_CONFIG_FAILURE_ACTIONS, (*byte)(unsafe.Pointer(&windows.SERVICE_FAILURE_ACTIONS{
		ResetPeriod:  86400,
		RebootMsg:    nil,
		Command:      nil,
		ActionsCount: uint32(len(actions)),
		Actions:      &actions[0],
	})))
	return nil
}

func removeService() error {
	mgr, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_ALL_ACCESS)
	if err != nil {
		return fmt.Errorf("OpenSCManager failed (need admin): %w", err)
	}
	defer windows.CloseServiceHandle(mgr)

	svcHandle, err := windows.OpenService(mgr, windows.StringToUTF16Ptr(serviceName), windows.SERVICE_ALL_ACCESS)
	if err != nil {
		return fmt.Errorf("Service not found: %w", err)
	}
	defer windows.CloseServiceHandle(svcHandle)

	var status windows.SERVICE_STATUS
	windows.ControlService(svcHandle, windows.SERVICE_CONTROL_STOP, &status)
	time.Sleep(2 * time.Second)

	return windows.DeleteService(svcHandle)
}

func runForeground() {
	log.SetOutput(os.Stdout)
	log.Println("SystemHelper watchdog foreground mode")
	setupExitEvent()
	ensureUpdateDir()
	cleanupStaleDirs()
	reportDiag("service-start-fg", serviceStateDiag(""))

	if p := findClient(); p != "" {
		log.Printf("Client found at: %s", p)
	}

	if !isClientRunning() {
		log.Println("Launching client...")
		maybeLaunchClient()
	}

	go func() {
		for pid := range clientExitCh {
			log.Printf("Exit watcher fired for client pid %d — immediate supervision", pid)
			if !isClientRunning() {
				maybeLaunchClient()
			} else {
				ensureExitWatcher(clientPID)
			}
		}
	}()

	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	for range ticker.C {
		if consumeExitRequest() {
			log.Println("Authorized exit requested — suppressing auto-relaunch until reboot")
			continue
		}
		if atomic.LoadInt32(&suppressLaunch) != 0 {
			if pid := findAnyClientPID(); pid != 0 && pid != clientPID {
				clientPID = pid
				atomic.StoreInt32(&suppressLaunch, 0)
				log.Printf("Manual client start detected pid=%d — resuming watchdog", pid)
			}
			continue
		}
		if p := findClient(); p != "" {
			checkForUpdate(filepath.Dir(p))
		}
		checkUpdateHealth()
		checkLaunchOutcome()
		if !isClientRunning() {
			log.Println("Client gone — relaunching...")
			maybeLaunchClient()
		} else {
			ensureExitWatcher(clientPID)
		}
	}
}
