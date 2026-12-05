import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch

from services import storage_permissions as permissions


class StoragePermissionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def test_repair_changes_directories_and_only_makes_image_files_readable(self):
        data = self.root / "data"
        images = data / "card-images" / "blobs" / "ab"
        images.mkdir(parents=True)
        auth = data / "auth"
        auth.mkdir()
        secret = auth / "jwt_secret.key"
        secret.write_bytes(b"test-secret")
        image = images / "image.img"
        image.write_bytes(b"cached-image")
        changes = []
        def record(path, mode):
            changes.append((path, mode))
            return 1
        # Exercise POSIX repair selection on Windows too, without changing ACLs.
        with patch.object(permissions, "_POSIX", True), patch.object(permissions, "_set_mode", side_effect=record):
            permissions.repair_tree(data)
            self.assertEqual({path for path, mode in changes}, {data, auth, images, images.parent, images.parent.parent})
            self.assertTrue(all(mode == 0o755 for path, mode in changes))
            changes.clear()
            permissions.repair_tree(data / "card-images", readable_images=True)
        self.assertIn((image, 0o644), changes)
        self.assertNotIn(secret, [path for path, mode in changes])
        self.assertEqual(secret.read_bytes(), b"test-secret")
        self.assertEqual(image.read_bytes(), b"cached-image")

    def test_an_unmodifiable_directory_is_reported_without_stopping_repair(self):
        data = self.root / "data"
        data.mkdir()
        (data / "child").mkdir()
        with patch.object(permissions, "_POSIX", True), \
             patch.object(permissions, "_set_mode", side_effect=[PermissionError("host ACL"), 1]), \
             self.assertLogs(permissions.logger, level="WARNING") as logs:
            self.assertEqual(permissions.repair_tree(data), 1)
        self.assertIn("host ACL", logs.output[0])

    @unittest.skipUnless(os.name == "posix", "Linux filesystem permission bits")
    def test_existing_restrictive_permissions_and_private_files(self):
        images = self.root / "images"
        child = images / "blobs"
        child.mkdir(parents=True)
        image = child / "cached.img"
        image.write_bytes(b"image")
        private = self.root / "jwt_secret.key"
        private.write_bytes(b"secret")
        private.chmod(0o600)
        images.chmod(0o700)
        child.chmod(0o700)
        image.chmod(0o600)
        permissions.repair_tree(self.root)
        permissions.repair_tree(images, readable_images=True)
        self.assertEqual(stat.S_IMODE(child.stat().st_mode), 0o755)
        self.assertEqual(stat.S_IMODE(image.stat().st_mode), 0o644)
        self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)

    @unittest.skipUnless(os.name == "posix", "Linux filesystem permission bits")
    def test_new_images_are_readable_even_with_a_restrictive_umask(self):
        from services import card_image_files, pokedex_images
        import httpx
        previous = os.umask(0o077)
        try:
            card_root = self.root / "cards"
            card_image_files.write("card:test:small", b"card-image", "image/png", root=card_root)
            with patch.object(pokedex_images, "CACHE_ROOT", self.root / "pokedex"), \
                 httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, content=b"artwork"))) as client:
                artwork = pokedex_images.fetch_image("artwork", 1, client=client)
        finally:
            os.umask(previous)
        for folder in [card_root, card_root / "blobs", card_root / "entries", artwork.parent, artwork.parent.parent]:
            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o755)
        for image in [*card_root.glob("blobs/*/*.img"), *card_root.glob("entries/*.json"), artwork]:
            self.assertEqual(stat.S_IMODE(image.stat().st_mode), 0o644)

    @unittest.skipUnless(os.name == "posix", "Linux symlink permissions")
    def test_repair_does_not_follow_symlinks_outside_storage(self):
        data = self.root / "data"
        data.mkdir()
        outside = self.root / "outside"
        outside.mkdir(mode=0o700)
        private = outside / "private.img"
        private.write_bytes(b"private")
        private.chmod(0o600)
        (data / "linked-directory").symlink_to(outside, target_is_directory=True)
        (data / "linked-image.img").symlink_to(private)
        permissions.repair_tree(data, readable_images=True)
        permissions.repair_tree(data / "linked-directory", readable_images=True)
        self.assertEqual(stat.S_IMODE(outside.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
