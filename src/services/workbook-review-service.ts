/**
 * W3-2 本机临时核对。只接受可信主进程提供的会话授权与系统选取器。
 * 不持久化路径、回执或结果，不接受渲染层传入的路径/授权/摘要。
 */
import { safeXlsxIngestionService, type SafeXlsxSheet } from './safe-xlsx-ingestion-service';
import { REVIEW_BUDGET } from './workbook-review-limits';
import { installedReviewHost, type ReviewHost } from './workbook-review-host';

export interface ReviewAuthority {
  /** 正向判定须涵盖当前会话、身份、许可、档位、独立核对权和来源策略。
   * 仅返回稳定的本次登录对象；拒绝返回 null；读取失败抛出。 */
  authorize(): object | null;
  pick(): Promise<string | null>;
  selectSheet(names: readonly string[]): Promise<number | null>;
}

export class WorkbookReviewError extends Error {
  constructor(readonly errorCode: string, message: string) { super(message); }
}

export interface ReviewInput {
  sheet: SafeXlsxSheet;
  sha256: string;
}

export class WorkbookReviewReader {
  private active?: AbortController;
  constructor(private readonly host: ReviewHost = installedReviewHost) {}

  assertReady(): void {
    try { this.host.ready(); }
    catch { throw new WorkbookReviewError('REVIEW_HOST_UNAVAILABLE', '当前未具备受限工作簿核对条件'); }
  }

  cancel(): void {
    this.active?.abort();
    this.active = undefined;
  }

  async open(source: ReviewAuthority): Promise<ReviewInput> {
    this.cancel();
    const token = new AbortController();
    this.active = token;
    const current = (): void => {
      if (token.signal.aborted || this.active !== token) {
        throw new WorkbookReviewError('REVIEW_CANCELLED', '本次核对已取消');
      }
    };
    let session: object | undefined;
    const check = (): void => {
      current();
      let actor: object | null;
      try { actor = source.authorize(); }
      catch (err) {
        if (err instanceof WorkbookReviewError && err.errorCode === 'REVIEW_HOST_UNAVAILABLE') throw err;
        throw new WorkbookReviewError('REVIEW_UNAVAILABLE', '暂时无法核实本机核对权限');
      }
      if (!actor || typeof actor !== 'object' || (session && actor !== session)) {
        throw new WorkbookReviewError('REVIEW_DENIED', '当前会话无权核对本机文件');
      }
      session = actor;
    };
    try {
      check();
      this.assertReady();
      const path = await source.pick();
      check();
      if (!path) throw new WorkbookReviewError('REVIEW_CANCELLED', '未选择文件');
      const options = { ...REVIEW_BUDGET, signal: token.signal, reviewHost: this.host, check };
      // 只持有目录和摘要，不缓存原表；两次读取必须逐字节一致。
      const manifest = await safeXlsxIngestionService.parseFile(path, { ...options, review: 'sheets' });
      check();
      const names = manifest.allSheetNames;
      const index = names.length === 1 ? 0 : await source.selectSheet(names.slice());
      check();
      if (index === null) throw new WorkbookReviewError('REVIEW_CANCELLED', '未选择工作表');
      if (!Number.isInteger(index) || index < 0 || index >= names.length) {
        throw new WorkbookReviewError('REVIEW_SHEETS', '所选工作表无效');
      }
      const physicalIndex = manifest.reviewSheetIndexes?.[index];
      if (physicalIndex == null || !Number.isSafeInteger(physicalIndex) || physicalIndex < 0) {
        throw new WorkbookReviewError('REVIEW_SHEETS', '工作表序号无法确认');
      }
      const result = await safeXlsxIngestionService.parseFile(path, {
        ...options, review: 'detail', sheet: physicalIndex,
      });
      check();
      const sheet = result.sheets[0];
      if (manifest.sha256 !== result.sha256 || result.sheets.length !== 1 ||
          !sheet?.review || sheet.name !== names[index] || sheet.truncated) {
        throw new WorkbookReviewError('REVIEW_CHANGED', '来源已变化，请重新打开');
      }
      return { sha256: result.sha256, sheet };
    } catch (error) {
      current();
      if (!(error instanceof WorkbookReviewError)) {
        // 错误也可能泄露文件信息；取得授权后才能交还受控解析错误。
        check();
        const code = (error as { errorCode?: string })?.errorCode;
        if (typeof code === 'string' && /^REVIEW_[A-Z_]+$/.test(code)) {
          throw new WorkbookReviewError(code, (error as Error).message);
        }
        throw new WorkbookReviewError('REVIEW_READ_FAILED', '工作簿无法完整读取，请检查文件类型和大小');
      }
      throw error;
    } finally {
      if (this.active === token) this.active = undefined;
    }
  }
}
