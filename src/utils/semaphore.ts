/**
 * 简单的并发信号量:限制同时运行的异步任务数,超出上限的任务排队等待。
 * 释放名额时直接移交给队首等待者,保证并发数不会瞬时超限。
 */
export class Semaphore {
	#active = 0;
	readonly #queue: Array<() => void> = [];
	readonly #limit: number;

	constructor(limit: number) {
		if (limit < 1) {
			throw new Error("Semaphore limit must be >= 1");
		}
		this.#limit = limit;
	}

	async run<T>(task: () => Promise<T>): Promise<T> {
		await this.#acquire();
		try {
			return await task();
		} finally {
			this.#release();
		}
	}

	#acquire(): Promise<void> {
		if (this.#active < this.#limit) {
			this.#active += 1;
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			this.#queue.push(resolve);
		});
	}

	#release() {
		const next = this.#queue.shift();
		if (next) {
			// 名额移交给等待者,#active 保持不变
			next();
		} else {
			this.#active -= 1;
		}
	}
}
