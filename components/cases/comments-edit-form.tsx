"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "@/components/ui/form";
import {
	type CommentFormInput,
	commentFormSchema,
} from "@/lib/schemas/comment";
import type { CommentResponse } from "@/lib/services/comment-service";
import { toast } from "@/lib/toast";
import useStore from "@/store/store";
import { Textarea } from "../ui/textarea";

interface CommentsEditFormProps {
	comment: CommentResponse;
	node: {
		type: string;
		data: {
			id: number | string;
		};
	};
	setEdit: Dispatch<SetStateAction<boolean>>;
}

const CommentsEditForm = ({ comment, setEdit }: CommentsEditFormProps) => {
	const { nodeComments, setNodeComments } = useStore();
	const [loading, setLoading] = useState<boolean>(false);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	const { id: commentId, content } = comment;
	const form = useForm<CommentFormInput>({
		resolver: zodResolver(commentFormSchema),
		defaultValues: {
			comment: content,
		},
	});

	async function onSubmit(values: CommentFormInput) {
		setLoading(true);

		try {
			// Use Next.js API route which handles both Prisma and Django auth
			const response = await fetch(`/api/comments/${commentId}`, {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ content: values.comment }),
			});

			if (!response.ok) {
				toast({
					variant: "destructive",
					title: "Failed to update comment",
					description: "Something went wrong trying to update the comment.",
				});
				return;
			}

			const updatedComment = await response.json();

			// Find the index of the updated comment in the existing comments array
			const updatedComments = nodeComments.map((com) =>
				com.id === updatedComment.id ? { ...com, ...updatedComment } : com
			);

			setNodeComments(updatedComments);
			setEdit(false);
		} catch (_error) {
			toast({
				variant: "destructive",
				title: "Failed to update comment",
				description: "Something went wrong trying to update the comment.",
			});
		} finally {
			setLoading(false);
		}
	}

	// Function to adjust the textarea height dynamically
	const autoResizeTextarea = useCallback(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = "auto"; // Reset the height
			textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`; // Set the height to match content
		}
	}, []);

	// Resize the textarea when the content or the form loads
	useEffect(() => {
		autoResizeTextarea(); // Initial resize
	}, [autoResizeTextarea]); // Re-run when the comment changes

	return (
		<Form {...form}>
			<form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}>
				<FormField
					control={form.control}
					name="comment"
					render={({ field }) => (
						<FormItem>
							<FormLabel className="sr-only">Edit comment</FormLabel>
							<FormControl>
								<Textarea
									placeholder="Type your message here."
									{...field}
									onInput={autoResizeTextarea}
									ref={(e) => {
										field.ref(e); // Integrate with react-hook-form
										textareaRef.current = e; // Set the local ref
									}} // Auto-resize on input
									style={{ overflow: "hidden" }} // Hide scrollbars
								/>
							</FormControl>
							<FormMessage />
						</FormItem>
					)}
				/>
				<div className="flex items-center justify-end gap-2">
					<Button
						className={"hover:bg-primary/20"}
						onClick={() => setEdit(false)}
						type="button"
						variant={"ghost"}
					>
						Cancel
					</Button>
					<Button disabled={loading} type="submit">
						{loading ? "Saving" : "Save"}
					</Button>
				</div>
			</form>
		</Form>
	);
};

export default CommentsEditForm;
