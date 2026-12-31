import { useTranslation } from 'react-i18next';

type FileTreeTruncatedNoteProps = {
  shown: number;
  indent?: number;
};

/** Rendered by FileTree and FileTreeNode under a folder with more entries than the server lists. */
export default function FileTreeTruncatedNote({ shown, indent = 8 }: FileTreeTruncatedNoteProps) {
  const { t } = useTranslation();
  return (
    <p className="py-1.5 pr-2 text-xs text-muted-foreground" style={{ paddingLeft: `${indent}px` }}>
      {t('fileTree.folderTruncated', 'Only the first {{shown}} items are shown. Search to find the rest.', { shown })}
    </p>
  );
}
