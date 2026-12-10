"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { type Dispatch, type SetStateAction, useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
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

interface NotesEditFormProps {
	note: CommentResponse;
	setEdit: Dispatch<SetStateAction<boolean | undefined>>;
}

const NotesEditForm = ({ note, setEdit }: NotesEditFormProps) => {
	const { caseNotes, setCaseNotes } = useStore();
	const [loading, setLoading] = useState<boolean>(false);
	const { id, content } = note;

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
			const response = await fetch(`/api/comments/${id}`, {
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
			const updatedComments = caseNotes.map((comment) =>
				comment.id === updatedComment.id
					? { ...comment, ...updatedComment }
					: comment
			);

			setCaseNotes(updatedComments);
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

	return (
		<Form {...form}>
			<form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}>
				<FormField
					control={form.control}
					name="comment"
					render={({ field }) => (
						<FormItem>
							{/* <FormLabel>Username</FormLabel> */}
							<FormControl>
								<Textarea placeholder="Type your message here." {...field} />
							</FormControl>
							<FormMessage />
						</FormItem>
					)}
				/>
				<div className="flex items-center justify-end gap-2">
					<Button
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

export default NotesEditForm;
