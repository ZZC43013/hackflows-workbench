#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {
  createBoardQuery,
  BoardQueryError,
  ERROR_CODES,
} = require('./index');

const HELP_TEXT = `离线工程查询与一致性核验 CLI (A2)

用法:
  node viewer-prototype/board-query/cli.js <command> [args] [options]

命令:
  designator <位号>              按位号查询器件与焊盘 (别名: part)
  pad <位号> <焊盘号>            按位号+焊盘号查询 (也支持 <位号>.<焊盘号> 或 <位号>:<焊盘号>)
  net <网络名>                   按网络名反查全部相关器件和焊盘
  verify                         校验唯一位号数、测点数、网络与坐标一致性
  summary                        查看快照元信息与统计摘要

选项:
  --manifest <path>              指定 manifest.json 路径 (默认: viewer-prototype/exports/hackflows/manifest.json)
  --nets <path>                  显式指定 *_nets.json 路径 (默认按相对路径定位 manifest 同目录)
  --csv <path>                   指定测点 CSV 参考文件 (默认仅对默认样本使用 项目资料/调试验收/测点.csv)
  --board <path>                 指定 board.json 参考文件 (默认仅对默认样本使用 team-kit/board.json)
  --no-ref                       禁用默认参考文件 (不加载 项目资料/调试验收/测点.csv 与 team-kit/board.json)
  --reference-project <name>     指定自定义参考文件归属工程名
  --pcb-index <n>                指定 manifest.pcbs 索引 (默认: 0)
  --compact                      输出单行紧凑 JSON
  -h, --help                     显示帮助
`;

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    help: false,
    compact: false,
    noRef: false,
    manifest: undefined,
    nets: undefined,
    csv: undefined,
    board: undefined,
    referenceProject: undefined,
    pcbIndex: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg === '--compact') {
      flags.compact = true;
      continue;
    }
    if (arg === '--no-ref') {
      flags.noRef = true;
      continue;
    }
    if (
      arg === '--manifest' ||
      arg === '--nets' ||
      arg === '--csv' ||
      arg === '--board' ||
      arg === '--reference-project' ||
      arg === '--pcb-index'
    ) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new BoardQueryError(
          ERROR_CODES.INVALID_QUERY,
          `选项 ${arg} 缺少参数值`,
          { flag: arg },
        );
      }
      i += 1;
      if (arg === '--manifest') flags.manifest = next;
      else if (arg === '--nets') flags.nets = next;
      else if (arg === '--csv') flags.csv = next;
      else if (arg === '--board') flags.board = next;
      else if (arg === '--reference-project') flags.referenceProject = next;
      else if (arg === '--pcb-index') {
        const parsed = Number.parseInt(next, 10);
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new BoardQueryError(
            ERROR_CODES.INVALID_QUERY,
            `--pcb-index 必须为非负整数: ${next}`,
            { flag: arg, value: next },
          );
        }
        flags.pcbIndex = parsed;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      throw new BoardQueryError(
        ERROR_CODES.INVALID_QUERY,
        `未知命令行选项: ${arg}`,
        { flag: arg },
      );
    }
    positionals.push(arg);
  }

  return { command: positionals[0] || null, args: positionals.slice(1), flags };
}

function buildOptionsFromFlags(flags, cwd) {
  const options = {};
  const resolveFromCwd = (p) => (path.isAbsolute(p) ? p : path.resolve(cwd, p));

  if (flags.manifest !== undefined) {
    options.manifestPath = resolveFromCwd(flags.manifest);
  }
  if (flags.nets !== undefined) {
    options.netsPath = resolveFromCwd(flags.nets);
  }
  if (flags.noRef) {
    options.useDefaultReferences = false;
    options.testPointsCsvPath = null;
    options.boardJsonPath = null;
  }
  if (flags.csv !== undefined) {
    options.testPointsCsvPath = resolveFromCwd(flags.csv);
  }
  if (flags.board !== undefined) {
    options.boardJsonPath = resolveFromCwd(flags.board);
  }
  if (flags.referenceProject !== undefined) {
    options.referenceProjectName = flags.referenceProject;
  }
  if (flags.pcbIndex !== undefined) {
    options.pcbIndex = flags.pcbIndex;
  }
  return options;
}

function formatJson(data, compact) {
  return compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
}

/**
 * Execute CLI command and return { exitCode, stdout, stderr }.
 *
 * @param {string[]} argv
 * @param {{ cwd?: string }} [runtime]
 */
function runCli(argv, runtime = {}) {
  const cwd = runtime.cwd || process.cwd();
  try {
    const { command, args, flags } = parseCliArgs(argv);
    if (flags.help || !command) {
      return {
        exitCode: flags.help ? 0 : 1,
        stdout: flags.help ? HELP_TEXT : '',
        stderr: flags.help ? '' : HELP_TEXT,
      };
    }

    const queryOptions = buildOptionsFromFlags(flags, cwd);
    const board = createBoardQuery(queryOptions);

    let result;
    let exitCode = 0;

    if (command === 'designator' || command === 'part') {
      if (args.length < 1) {
        throw new BoardQueryError(
          ERROR_CODES.INVALID_QUERY,
          '缺少位号参数，用法: designator <位号>',
          { command },
        );
      }
      result = board.queryDesignator(args[0]);
    } else if (command === 'pad' || command === 'pin') {
      let designator;
      let padNumber;
      if (args.length >= 2) {
        [designator, padNumber] = args;
      } else if (args.length === 1 && /[.:]/.test(args[0])) {
        const splitIdx = args[0].search(/[.:]/);
        designator = args[0].slice(0, splitIdx);
        padNumber = args[0].slice(splitIdx + 1);
      } else {
        throw new BoardQueryError(
          ERROR_CODES.INVALID_QUERY,
          '缺少位号或焊盘号参数，用法: pad <位号> <焊盘号>',
          { command, args },
        );
      }
      result = board.queryPad(designator, padNumber);
    } else if (command === 'net') {
      if (args.length < 1) {
        throw new BoardQueryError(
          ERROR_CODES.INVALID_QUERY,
          '缺少网络名参数，用法: net <网络名>',
          { command },
        );
      }
      result = board.queryNet(args[0]);
    } else if (command === 'verify') {
      result = board.verify();
      exitCode = result.ok ? 0 : 1;
    } else if (command === 'summary') {
      result = board.getSummary();
    } else {
      throw new BoardQueryError(
        ERROR_CODES.INVALID_QUERY,
        `不支持的命令: ${command}`,
        { command, supported: ['designator', 'pad', 'net', 'verify', 'summary'] },
      );
    }

    return {
      exitCode,
      stdout: `${formatJson(result, flags.compact)}\n`,
      stderr: '',
    };
  } catch (err) {
    const payload =
      err instanceof BoardQueryError
        ? err.toJSON()
        : {
            error: {
              name: err?.name || 'Error',
              code: 'UNEXPECTED_ERROR',
              message: err?.message || String(err),
            },
          };
    return {
      exitCode: 1,
      stdout: '',
      stderr: `${JSON.stringify(payload, null, 2)}\n`,
    };
  }
}

if (require.main === module) {
  const outcome = runCli(process.argv.slice(2));
  if (outcome.stdout) process.stdout.write(outcome.stdout);
  if (outcome.stderr) process.stderr.write(outcome.stderr);
  process.exitCode = outcome.exitCode;
}

module.exports = {
  runCli,
  parseCliArgs,
};
