"use client";

import { useCallback } from "react";
import { logger } from "@/lib/logger";
import {
	applyRedo,
	applyUndo,
	HistoryRequestError,
} from "@/lib/services/history-service";
import { toastError, toastSuccess } from "@/lib/toast";
import useHistoryStore from "@/store/history-store";
import useStore from "@/store/store";
import type { HistoryEntry } from "@/types/history";

const log = logger.child({ component: "use-history" });

/**
 * Hook for managing undo/redo operations in the diagram editor.
 *
 * Provides undo/redo actions and state information.
 */
export function useHistory() {
	const {
		undoStack,
		redoStack,
		isApplying,
		popUndo,
		popRedo,
		pushUndo,
		pushRedo,
		setIsApplying,
	} = useHistoryStore();

	const { assuranceCase, setAssuranceCase } = useStore();

	const canUndo = undoStack.length > 0 && !isApplying;
	const canRedo = redoStack.length > 0 && !isApplying;

	/**
	 * Refetches the case data after an undo/redo operation.
	 */
	const refetchCase = useCallback(async () => {
		if (!assuranceCase?.id) {
			return;
		}

		try {
			const response = await fetch(`/api/cases/${assuranceCase.id}`);
			if (response.ok) {
				const data = await response.json();
				setAssuranceCase(data);
			}
		} catch (error) {
			log.error("Failed to refetch case", { error });
		}
	}, [assuranceCase?.id, setAssuranceCase]);

	/**
	 * Tells the person an undo or redo failed. A refusal by the server means the
	 * step cannot be applied as recorded: the reason is shown, the case is read
	 * again and the step is dropped. A lost connection or a failure on the
	 * server's side may pass, so the step goes back on the list it came from.
	 */
	const reportFailure = useCallback(
		async (
			action: "Undo" | "Redo",
			error: unknown,
			entry: HistoryEntry | undefined,
			putBack: (entry: HistoryEntry) => void
		) => {
			const refused =
				error instanceof HistoryRequestError && error.status < 500;
			if (refused) {
				toastError(`${action} failed: ${error.message}`);
				await refetchCase();
				return;
			}
			if (entry) {
				putBack(entry);
			}
			toastError(
				`${action} failed: the change could not be reached. Try again.`
			);
		},
		[refetchCase]
	);

	/**
	 * Undoes the last operation.
	 */
	const undo = useCallback(async () => {
		if (!canUndo) {
			return;
		}

		setIsApplying(true);
		const entry = popUndo();

		try {
			if (!entry) {
				return;
			}

			// Apply undo operations in reverse order
			const reversedCommands = [...entry.commands].reverse();
			for (const command of reversedCommands) {
				await applyUndo(command);
			}

			// Move to redo stack
			pushRedo(entry);

			// Refetch case to update UI
			await refetchCase();

			toastSuccess(`Undid: ${entry.description}`);
		} catch (error) {
			log.error("Undo failed", { error });
			await reportFailure("Undo", error, entry, pushUndo);
		} finally {
			setIsApplying(false);
		}
	}, [
		canUndo,
		popUndo,
		pushRedo,
		pushUndo,
		refetchCase,
		reportFailure,
		setIsApplying,
	]);

	/**
	 * Redoes the last undone operation.
	 */
	const redo = useCallback(async () => {
		if (!canRedo) {
			return;
		}

		setIsApplying(true);
		const entry = popRedo();

		try {
			if (!entry) {
				return;
			}

			// Apply redo operations in original order
			for (const command of entry.commands) {
				await applyRedo(command);
			}

			// Move back to undo stack
			pushUndo(entry);

			// Refetch case to update UI
			await refetchCase();

			toastSuccess(`Redid: ${entry.description}`);
		} catch (error) {
			log.error("Redo failed", { error });
			await reportFailure("Redo", error, entry, pushRedo);
		} finally {
			setIsApplying(false);
		}
	}, [
		canRedo,
		popRedo,
		pushRedo,
		pushUndo,
		refetchCase,
		reportFailure,
		setIsApplying,
	]);

	return {
		undo,
		redo,
		canUndo,
		canRedo,
		isApplying,
		undoStackLength: undoStack.length,
		redoStackLength: redoStack.length,
	};
}
